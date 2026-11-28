"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.forgetTargets = void 0;
exports.registerDocumentHooks = registerDocumentHooks;
exports.publishDue = publishDue;
const strapi_1 = require("../strapi");
const settings_1 = require("./settings");
const posts_1 = require("./posts");
const content_1 = require("./content");
const linkback_1 = require("./linkback");
const taxonomy_1 = require("./taxonomy");
const jobs_1 = require("./jobs");
const lock_1 = require("./lock");
const log_1 = require("./log");
// Watches Strapi's Document Service: publishing a post made from a delivery runs the steps of
// guide/complete-integration.md, "When a post becomes public", and a change of a category or a
// tag goes to the queue of single changes ("Sending and setting terms").
let cached = null;
async function targets() {
    if (cached && Date.now() - cached.at < 10000)
        return cached;
    try {
        const t = (0, posts_1.target)(await (0, settings_1.getSettings)());
        cached = { at: Date.now(), t, terms: (0, taxonomy_1.termTargets)(t) };
    }
    catch {
        cached = { at: Date.now(), t: null, terms: { category: null, tag: null } };
    }
    return cached;
}
const forgetTargets = () => {
    cached = null;
};
exports.forgetTargets = forgetTargets;
function registerDocumentHooks(strapi) {
    strapi.documents.use(async (ctx, next) => {
        var _a, _b, _c, _d, _e;
        const { t, terms } = await targets();
        const isPost = t && ctx.uid === t.uid;
        const taxonomy = (((_a = Object.entries(terms).find(([, uid]) => uid && uid === ctx.uid)) === null || _a === void 0 ? void 0 : _a[0]) || null);
        if (isPost && ctx.action === 'publish' && !(0, strapi_1.isInternal)('delivery') && ((_b = ctx.params) === null || _b === void 0 ? void 0 : _b.documentId)) {
            const s = await (0, settings_1.getSettings)();
            await (0, content_1.resolveOwnLinks)(s, t, ctx.params.documentId).catch((error) => (0, log_1.log)('delivery', `Could not resolve links before publishing: ${error.message}`, { level: 'warn' }));
        }
        let before = null;
        if (taxonomy && ctx.action === 'delete' && ((_c = ctx.params) === null || _c === void 0 ? void 0 : _c.documentId)) {
            before = await (0, strapi_1.st)().db.query(ctx.uid).findOne({ where: { documentId: ctx.params.documentId } });
        }
        const result = await next();
        try {
            if (isPost && ctx.action === 'publish' && !(0, strapi_1.isInternal)('delivery')) {
                const ids = [((_d = ctx.params) === null || _d === void 0 ? void 0 : _d.documentId) || (result === null || result === void 0 ? void 0 : result.documentId)].filter(Boolean);
                await (0, linkback_1.afterPublished)(ids);
                // Report after the editor's request (and its transaction) is done.
                setTimeout(() => void (0, jobs_1.runDue)({ types: ['linkback'] }).catch(() => undefined), 1500);
            }
            if (taxonomy && ['create', 'update', 'publish'].includes(ctx.action)) {
                const doc = ((_e = result === null || result === void 0 ? void 0 : result.entries) === null || _e === void 0 ? void 0 : _e[0]) || result;
                if (doc === null || doc === void 0 ? void 0 : doc.documentId)
                    await (0, taxonomy_1.queueTermChange)(taxonomy, doc, false);
            }
            if (taxonomy && ctx.action === 'delete' && before)
                await (0, taxonomy_1.queueTermChange)(taxonomy, before, true);
        }
        catch (error) {
            await (0, log_1.log)('delivery', `Hook failed: ${error.message}`, { level: 'warn' });
        }
        return result;
    });
}
// Scheduled posts: Strapi has no scheduler of its own for drafts, so the plugin publishes
// posts whose time came, through the same Document Service an editor uses, and the publish
// hook above reports them (complete-integration.md, Background jobs, "Scheduled publishing").
async function publishDue() {
    const due = await (0, content_1.articles)().findMany({ where: { scheduled_at: { $lte: new Date() } }, limit: 20 });
    if (!due.length)
        return;
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    for (const rec of due) {
        await (0, lock_1.withLock)(`article:${rec.article_id}`, 2000, 60000, async () => {
            const fresh = await (0, content_1.articles)().findOne({ where: { id: rec.id } });
            if (!(fresh === null || fresh === void 0 ? void 0 : fresh.scheduled_at) || new Date(fresh.scheduled_at) > new Date())
                return;
            await (0, content_1.articles)().update({ where: { id: rec.id }, data: { scheduled_at: null } });
            try {
                await (0, posts_1.publish)(t, rec.document_id);
                await (0, log_1.log)('delivery', 'Published at its scheduled time.', { articleId: rec.article_id });
            }
            catch (error) {
                await (0, log_1.log)('delivery', `Scheduled publishing failed: ${error.message}`, { articleId: rec.article_id, level: 'error' });
            }
        });
    }
}
