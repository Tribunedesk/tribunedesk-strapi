"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.termTargets = termTargets;
exports.termsForDelivery = termsForDelivery;
exports.termsOnPost = termsOnPost;
exports.fullRun = fullRun;
exports.queueTermChange = queueTermChange;
exports.sendTermChanges = sendTermChanges;
const node_crypto_1 = require("node:crypto");
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const api_1 = require("./api");
const posts_1 = require("./posts");
const settings_1 = require("./settings");
const lock_1 = require("./lock");
const log_1 = require("./log");
const sanitize_1 = require("../lib/sanitize");
const KEY = { category: 'categories', tag: 'tags' };
function termTargets(t) {
    const of = (path) => {
        const attr = path ? (0, posts_1.attributeAt)(t.ct, path) : null;
        return (attr === null || attr === void 0 ? void 0 : attr.type) === 'relation' ? attr.target : null;
    };
    return { category: of(t.fields.categories), tag: of(t.fields.tags) };
}
const nameOf = (s, term) => { var _a; return (0, sanitize_1.plainText)((_a = term === null || term === void 0 ? void 0 : term[s.termNameField]) !== null && _a !== void 0 ? _a : ''); };
async function findTerm(s, uid, item) {
    var _a, _b;
    const q = (0, strapi_1.st)().db.query(uid);
    const dp = (_b = (_a = (0, strapi_1.st)().contentType(uid)) === null || _a === void 0 ? void 0 : _a.options) === null || _b === void 0 ? void 0 : _b.draftAndPublish;
    const base = dp ? { publishedAt: { $notNull: true } } : {};
    if (typeof item.cms_term_id === 'string' && item.cms_term_id) {
        const byId = await q.findOne({ where: { ...base, documentId: item.cms_term_id } });
        if (byId)
            return byId;
    }
    if (typeof item.name === 'string' && item.name.trim()) {
        return q.findOne({ where: { ...base, [s.termNameField]: { $eqi: item.name.trim() } } });
    }
    return null;
}
// Sets exactly the terms a delivery names; a missing key leaves that taxonomy alone, an
// empty list clears it, a non-empty list of which nothing was found leaves it alone. A term
// is never created.
async function termsForDelivery(s, t, taxonomy) {
    const out = { data: {}, ignored: [] };
    if (!taxonomy || typeof taxonomy !== 'object')
        return out;
    const targets = termTargets(t);
    for (const tax of ['category', 'tag']) {
        const list = taxonomy[KEY[tax]];
        const uid = targets[tax];
        if (!Array.isArray(list) || !uid)
            continue;
        const other = targets[tax === 'category' ? 'tag' : 'category'];
        const found = [];
        let named = 0;
        for (const item of list) {
            if (!item || typeof item.name !== 'string' || !item.name.trim())
                continue;
            named += 1;
            const term = await findTerm(s, uid, item);
            if (term) {
                if (!found.includes(term.documentId))
                    found.push(term.documentId);
            }
            else if (other && other !== uid && (await findTerm(s, other, item))) {
                out.ignored.push({ name: item.name, reason: 'wrong_taxonomy' });
            }
            else {
                out.ignored.push({ name: item.name, reason: 'unknown_term' });
            }
        }
        if (named > 0 && found.length === 0)
            continue;
        const key = tax === 'category' ? 'categories' : 'tags';
        out.data[t.fields[key]] = (0, posts_1.relationValue)(t, key, found);
    }
    return out;
}
function termsOnPost(s, t, doc) {
    const list = (path) => {
        if (!path)
            return [];
        const v = doc === null || doc === void 0 ? void 0 : doc[path];
        const arr = Array.isArray(v) ? v : v ? [v] : [];
        return arr.map((term) => ({ cms_term_id: String(term.documentId), name: nameOf(s, term) }));
    };
    return { categories: list(t.fields.categories), tags: list(t.fields.tags) };
}
// --- Sending the CMS's terms ---------------------------------------------------------
async function allTerms(s, t) {
    var _a, _b;
    const targets = termTargets(t);
    const items = [];
    for (const tax of ['category', 'tag']) {
        const uid = targets[tax];
        if (!uid)
            continue;
        const dp = (_b = (_a = (0, strapi_1.st)().contentType(uid)) === null || _a === void 0 ? void 0 : _a.options) === null || _b === void 0 ? void 0 : _b.draftAndPublish;
        const rows = await (0, strapi_1.st)().db.query(uid).findMany({
            where: dp ? { publishedAt: { $notNull: true } } : {},
            orderBy: { id: 'asc' },
        });
        for (const row of rows) {
            const name = nameOf(s, row);
            if (!name)
                continue;
            items.push({ taxonomy: tax, cms_term_id: String(row.documentId), name, ...(row.slug ? { slug: String(row.slug) } : {}) });
        }
    }
    return items;
}
// One full run: pages of up to 1000, one run_id, is_last on the last; the position is kept
// after each accepted page and a run open 23 hours starts over.
async function fullRun() {
    const result = await (0, lock_1.withLock)('taxonomy-run', 0, 30 * 60000, async () => {
        const s = await (0, settings_1.getSettings)();
        const t = (0, posts_1.target)(s);
        const items = await allTerms(s, t);
        let run = await (0, settings_1.getState)('taxonomy-run', null);
        if (!run || Date.now() - run.started_at > 23 * 3600000 || run.position > items.length) {
            run = { run_id: (0, node_crypto_1.randomUUID)(), started_at: Date.now(), position: 0 };
        }
        let pages = 0;
        for (;;) {
            const page = items.slice(run.position, run.position + 1000);
            const isLast = run.position + page.length >= items.length;
            const res = await (0, api_1.call)('POST', '/v3/cms/taxonomy/terms', { run_id: run.run_id, items: page, is_last: isLast }, 30000);
            if (res.status === 409) {
                // The run was abandoned or expired: start a new one next time.
                await (0, settings_1.setState)('taxonomy-run', null);
                return { ok: false, pages, message: 'The category run was refused (409); a new run starts next time.' };
            }
            if (res.status !== 200) {
                await (0, settings_1.setState)('taxonomy-run', run);
                return { ok: false, pages, message: `The category run stopped at HTTP ${res.status}.` };
            }
            pages += 1;
            run.position += page.length;
            if (isLast) {
                await (0, settings_1.setState)('taxonomy-run', null);
                await (0, settings_1.setState)('taxonomy-last-full', Date.now());
                return { ok: true, pages, message: `Sent ${items.length} categories and tags in ${pages} page(s).` };
            }
            await (0, settings_1.setState)('taxonomy-run', run);
        }
    });
    if (!result.ok)
        return { ok: false, pages: 0, message: 'Another category run is in progress.' };
    await (0, log_1.log)('delivery', result.value.message, { level: result.value.ok ? 'info' : 'warn' });
    return result.value;
}
async function queueTermChange(tax, term, deleted) {
    const s = await (0, settings_1.getSettings)();
    const name = nameOf(s, term);
    if (!name || !(term === null || term === void 0 ? void 0 : term.documentId))
        return;
    const q = (0, strapi_1.st)().db.query(models_1.UID.termChange);
    await q.create({
        data: { taxonomy: tax, cms_term_id: String(term.documentId), name, slug: term.slug ? String(term.slug) : null, deleted, created_at: new Date() },
    });
    if ((await q.count()) > 5000) {
        // The daily full run makes up for dropped changes.
        const old = await q.findMany({ orderBy: { id: 'asc' }, limit: 1000, select: ['id'] });
        await q.deleteMany({ where: { id: { $in: old.map((r) => r.id) } } });
    }
}
async function sendTermChanges() {
    const q = (0, strapi_1.st)().db.query(models_1.UID.termChange);
    const rows = await q.findMany({ orderBy: { id: 'asc' }, limit: 1000 });
    if (!rows.length)
        return;
    const items = rows.map((r) => ({
        taxonomy: r.taxonomy,
        cms_term_id: r.cms_term_id,
        name: r.name,
        ...(r.slug ? { slug: r.slug } : {}),
        ...(r.deleted ? { deleted: true } : {}),
    }));
    try {
        const res = await (0, api_1.call)('POST', '/v3/cms/taxonomy/terms', { items }, 15000);
        if (res.status === 200) {
            await q.deleteMany({ where: { id: { $in: rows.map((r) => r.id) } } });
        }
        else if (!(0, api_1.isRetryable)(res.status) && res.status !== 403 && res.status !== 501) {
            await (0, log_1.log)('delivery', `Category changes refused (HTTP ${res.status}); the next full run carries them.`, { level: 'warn' });
            await q.deleteMany({ where: { id: { $in: rows.map((r) => r.id) } } });
        }
    }
    catch (error) {
        await (0, log_1.log)('delivery', `Category changes not sent: ${error.message}`, { level: 'warn' });
    }
}
