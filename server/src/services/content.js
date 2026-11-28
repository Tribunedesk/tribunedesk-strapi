"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.articles = void 0;
exports.placeholderIds = placeholderIds;
exports.addressesOf = addressesOf;
exports.render = render;
exports.renderFor = renderFor;
exports.resolveOwnLinks = resolveOwnLinks;
exports.repairEarlierPosts = repairEarlierPosts;
exports.readMoreOf = readMoreOf;
exports.storeBacklinkSources = storeBacklinkSources;
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const sanitize_1 = require("../lib/sanitize");
const publication_1 = require("../lib/publication");
const posts_1 = require("./posts");
const log_1 = require("./log");
// Internal links (guide/3-full-content.md, "Internal links"; guide/complete-integration.md,
// "When a post becomes public"). The post keeps the filtered body with its placeholders
// (`source_html`); what an editor sees is that body with every placeholder whose target is
// public replaced by the target's address, and every other placeholder reduced to its text.
const articles = () => (0, strapi_1.st)().db.query(models_1.UID.article);
exports.articles = articles;
function placeholderIds(html, prefix) {
    if (!prefix)
        return [];
    const ids = new Set();
    const re = /href\s*=\s*"([^"]*)"/gi;
    for (const m of html.matchAll(re)) {
        const href = m[1].replace(/&amp;/g, '&');
        if (!href.startsWith(prefix))
            continue;
        const id = href.slice(prefix.length).split(/[/?#]/)[0].toLowerCase();
        if (publication_1.UUID.test(id))
            ids.add(id);
    }
    return [...ids];
}
// The public address of the post made from each article, or null.
async function addressesOf(s, t, ids) {
    const out = new Map();
    for (const id of ids) {
        const rec = await (0, exports.articles)().findOne({ where: { article_id: id } });
        const pub = (rec === null || rec === void 0 ? void 0 : rec.document_id) ? await (0, posts_1.getPublished)(t, rec.document_id) : null;
        out.set(id, pub ? (0, posts_1.permalinkOf)(s, t, pub) : null);
    }
    return out;
}
function render(source, prefix, addresses) {
    if (!prefix)
        return source;
    return (0, sanitize_1.sanitizeArticleHtml)(source, {
        rewriteLink: (href) => {
            var _a;
            if (!href.startsWith(prefix))
                return undefined;
            const id = href.slice(prefix.length).split(/[/?#]/)[0].toLowerCase();
            return (_a = addresses.get(id)) !== null && _a !== void 0 ? _a : null;
        },
    });
}
async function renderFor(s, t, rec, source = rec.source_html) {
    var _a;
    const prefix = (_a = rec.state) === null || _a === void 0 ? void 0 : _a.link_prefix;
    const ids = placeholderIds(source || '', prefix);
    return render(source || '', prefix, await addressesOf(s, t, ids));
}
// Re-renders the body of one post, unless an editor changed it since we wrote it.
async function rerender(s, t, rec) {
    const body = t.fields.body;
    if (!body || !rec.source_html)
        return false;
    const html = await renderFor(s, t, rec);
    if (html === rec.rendered_html)
        return false;
    const draft = await (0, posts_1.getDraft)(t, rec.document_id);
    if (!draft)
        return false;
    const published = await (0, posts_1.getPublished)(t, rec.document_id);
    if (published) {
        if ((0, posts_1.getPath)(published, body) !== rec.rendered_html)
            return false;
        await (0, posts_1.fillPublic)(t, rec.document_id, { [body]: html });
    }
    else {
        if ((0, posts_1.getPath)(draft, body) !== rec.rendered_html)
            return false;
        await (0, posts_1.updateDraft)(t, rec.document_id, { [body]: html });
    }
    await (0, exports.articles)().update({ where: { id: rec.id }, data: { rendered_html: html } });
    return true;
}
// Before a post is published: its own placeholders whose targets are public get their
// addresses in the draft, so the published copy carries them.
async function resolveOwnLinks(s, t, documentId) {
    const rec = await (0, exports.articles)().findOne({ where: { document_id: documentId } });
    if (!(rec === null || rec === void 0 ? void 0 : rec.source_html) || !t.fields.body)
        return;
    const draft = await (0, posts_1.getDraft)(t, documentId);
    if (!draft || (0, posts_1.getPath)(draft, t.fields.body) !== rec.rendered_html)
        return;
    const html = await renderFor(s, t, rec);
    if (html !== rec.rendered_html) {
        await (0, posts_1.updateDraft)(t, documentId, { [t.fields.body]: html });
        await (0, exports.articles)().update({ where: { id: rec.id }, data: { rendered_html: html } });
    }
}
// After a post became public: earlier posts that link to it get its address. Bounded like
// the WordPress plugin (50 posts); the rest are repaired when they are delivered again.
async function repairEarlierPosts(s, t, articleId) {
    const rows = await (0, exports.articles)().findMany({
        where: { link_targets: { $contains: articleId }, article_id: { $ne: articleId } },
        limit: 51,
    });
    if (rows.length > 50) {
        await (0, log_1.log)('delivery', 'More than 50 posts link to this article; the first 50 were repaired.', { articleId, level: 'warn' });
    }
    for (const rec of rows.slice(0, 50)) {
        await rerender(s, t, rec).catch((error) => (0, log_1.log)('delivery', `Could not repair links: ${error.message}`, { articleId: rec.article_id, level: 'warn' }));
    }
}
// The "read more" box (guide/3-full-content.md): the articles whose `backlink_sources`
// name this one, shown on this post when they are public.
async function readMoreOf(s, t, articleId) {
    const rows = await (0, strapi_1.st)().db.query(models_1.UID.readMore).findMany({
        where: { source_article_id: articleId },
        orderBy: [{ distance: 'asc' }, { id: 'asc' }],
    });
    const out = [];
    for (const row of rows) {
        if (row.target_article_id === articleId || out.includes(row.target_article_id))
            continue;
        const rec = await (0, exports.articles)().findOne({ where: { article_id: row.target_article_id } });
        if ((rec === null || rec === void 0 ? void 0 : rec.document_id) && (await (0, posts_1.getPublished)(t, rec.document_id)))
            out.push(row.target_article_id);
    }
    return out;
}
async function storeBacklinkSources(articleId, sources) {
    // A missing key or null leaves the links alone; a list replaces the previous one.
    if (!Array.isArray(sources))
        return;
    const q = (0, strapi_1.st)().db.query(models_1.UID.readMore);
    await q.deleteMany({ where: { target_article_id: articleId } });
    for (const src of sources) {
        const id = typeof (src === null || src === void 0 ? void 0 : src.article_id) === 'string' ? src.article_id.toLowerCase() : null;
        if (!id || id === articleId)
            continue;
        await q.create({
            data: { source_article_id: id, target_article_id: articleId, distance: typeof src.distance === 'number' ? src.distance : null },
        });
    }
}
