"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.socialFlagOf = socialFlagOf;
exports.itemFor = itemFor;
exports.afterPublished = afterPublished;
exports.backfill = backfill;
const strapi_1 = require("../strapi");
const publication_1 = require("../lib/publication");
const api_1 = require("./api");
const jobs_1 = require("./jobs");
const posts_1 = require("./posts");
const settings_1 = require("./settings");
const content_1 = require("./content");
const log_1 = require("./log");
// Level 2, the link back (guide/2-link-back.md; guide/complete-integration.md, "When a post
// becomes public" and "Reporting addresses").
// The retries of the WordPress plugin 2.8.1: more than a day, waiting longer each time.
const RETRY_SECONDS = [300, 900, 3600, 10800, 21600, 54000];
function socialFlagOf(t, doc) {
    if (!t.fields.socialExclude)
        return undefined;
    const v = (0, posts_1.getPath)(doc, t.fields.socialExclude);
    return v === true || v === 1 || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}
async function itemFor(s, t, rec) {
    const pub = (rec === null || rec === void 0 ? void 0 : rec.document_id) ? await (0, posts_1.getPublished)(t, rec.document_id) : null;
    if (!pub)
        return null;
    const url = (0, posts_1.permalinkOf)(s, t, pub);
    if (!url || !publication_1.UUID.test(rec.article_id))
        return null;
    const social = socialFlagOf(t, pub);
    const published = pub.publishedAt ? new Date(pub.publishedAt).toISOString() : new Date().toISOString();
    return {
        article_id: rec.article_id.toLowerCase(),
        url,
        published_at: published,
        ...(social !== undefined ? { social_queue_exclude: social } : {}),
    };
}
// Sends one report now; the answer says what to do next.
async function sendReport(rec, attempts, force) {
    var _a, _b, _c, _d, _e, _f, _g;
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    const item = await itemFor(s, t, rec);
    if (!item)
        return { done: true };
    const social = item.social_queue_exclude;
    if (!force && rec.reported_url === item.url && (social === undefined || rec.reported_social === social)) {
        return { done: true };
    }
    let res;
    try {
        res = await (0, api_1.call)('POST', '/v3/cms/articles/published', { items: [item] }, 5000);
    }
    catch (error) {
        if (error instanceof api_1.ApiUnavailable) {
            await (0, log_1.log)('delivery', `Link back not sent: ${error.message} A token with articles:write is needed.`, { articleId: rec.article_id, level: 'warn' });
            return { done: true };
        }
        return retry(attempts, null, `network error: ${error.message}`);
    }
    if (res.status === 200) {
        const result = ((_c = (_b = (_a = res.json) === null || _a === void 0 ? void 0 : _a.results) === null || _b === void 0 ? void 0 : _b[0]) === null || _c === void 0 ? void 0 : _c.status) || ((_f = (_e = (_d = res.json) === null || _d === void 0 ? void 0 : _d.results) === null || _e === void 0 ? void 0 : _e[0]) === null || _f === void 0 ? void 0 : _f.result) || 'ok';
        if (result === 'ok') {
            await (0, content_1.articles)().update({ where: { id: rec.id }, data: { reported_url: item.url, reported_social: social !== null && social !== void 0 ? social : null } });
            await (0, log_1.log)('delivery', `Link back sent: ${item.url}`, { articleId: rec.article_id });
        }
        else {
            // not_found and invalid_url are different faults, logged and not retried unchanged.
            await (0, log_1.log)('delivery', `Link back answered ${result} for ${item.url}`, { articleId: rec.article_id, level: 'warn' });
        }
        return { done: true };
    }
    if ((0, api_1.isRetryable)(res.status))
        return retry(attempts, res.retryAfter, `HTTP ${res.status}`);
    await (0, log_1.log)('delivery', `Link back refused with HTTP ${res.status} (${((_g = res.json) === null || _g === void 0 ? void 0 : _g.code) || 'no code'}).`, { articleId: rec.article_id, level: 'warn' });
    return { done: true };
}
function retry(attempts, retryAfter, error) {
    if (attempts >= RETRY_SECONDS.length)
        return { retryInSeconds: -1, error };
    return { retryInSeconds: Math.max(RETRY_SECONDS[attempts], retryAfter || 0), error };
}
(0, jobs_1.registerJob)('linkback', async (payload) => {
    const rec = await (0, content_1.articles)().findOne({ where: { article_id: payload.article_id } });
    if (!rec)
        return { done: true };
    const job = await (0, strapi_1.st)().db.query('tribunedesk::job').findOne({ where: { unique_key: `linkback:${payload.article_id}` } });
    return sendReport(rec, (job === null || job === void 0 ? void 0 : job.attempts) || 0, Boolean(payload.force));
});
// Called after Strapi published posts (by an editor, bulk publishing, the scheduler or the
// API). Reports go through the queue; a single publication waits for its report at most
// about 5 seconds, so publishing never blocks on Tribune Desk.
async function afterPublished(documentIds, opts = {}) {
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    for (const documentId of documentIds) {
        const rec = await (0, content_1.articles)().findOne({ where: { document_id: documentId } });
        if (!rec)
            continue;
        await (0, content_1.repairEarlierPosts)(s, t, rec.article_id);
        if (opts.inDelivery)
            continue;
        await (0, jobs_1.enqueue)('linkback', { article_id: rec.article_id, force: Boolean(opts.force) }, { uniqueKey: `linkback:${rec.article_id}` });
    }
    if (opts.wait && documentIds.length === 1) {
        await Promise.race([
            (0, jobs_1.runDue)({ types: ['linkback'] }),
            new Promise((r) => setTimeout(r, 5000)),
        ]).catch(() => undefined);
    }
}
// Posts that were public before the integration had its token, 100 per request, oldest
// first, with a cursor so an interrupted backfill goes on.
async function backfill() {
    var _a, _b, _c, _d;
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    let cursor = await (0, settings_1.getState)('linkback-backfill', 0);
    let sent = 0;
    for (;;) {
        const rows = await (0, content_1.articles)().findMany({ where: { id: { $gt: cursor }, reported_url: { $null: true } }, orderBy: { id: 'asc' }, limit: 100 });
        if (!rows.length)
            break;
        const items = [];
        for (const rec of rows) {
            const item = await itemFor(s, t, rec);
            if (item)
                items.push({ rec, item });
        }
        if (items.length) {
            const res = await (0, api_1.call)('POST', '/v3/cms/articles/published', { items: items.map((x) => x.item) }, 30000);
            if (res.status === 429) {
                await new Promise((r) => setTimeout(r, (res.retryAfter || 5) * 1000));
                continue;
            }
            if (res.status !== 200) {
                await (0, settings_1.setState)('linkback-backfill', cursor);
                return `Backfill stopped at HTTP ${res.status}; it goes on from here next time.`;
            }
            for (const [i, { rec, item }] of items.entries()) {
                if ((((_c = (_b = (_a = res.json) === null || _a === void 0 ? void 0 : _a.results) === null || _b === void 0 ? void 0 : _b[i]) === null || _c === void 0 ? void 0 : _c.status) || 'ok') === 'ok') {
                    await (0, content_1.articles)().update({ where: { id: rec.id }, data: { reported_url: item.url, reported_social: (_d = item.social_queue_exclude) !== null && _d !== void 0 ? _d : null } });
                    sent += 1;
                }
            }
        }
        cursor = rows[rows.length - 1].id;
        await (0, settings_1.setState)('linkback-backfill', cursor);
    }
    await (0, settings_1.setState)('linkback-backfill', 0);
    return `Backfill sent ${sent} address(es).`;
}
