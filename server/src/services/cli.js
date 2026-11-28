"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.strapiInstance = void 0;
exports.run = run;
const strapi_1 = require("../strapi");
const settings_1 = require("./settings");
const posts_1 = require("./posts");
const content_1 = require("./content");
const authors_1 = require("./authors");
const taxonomy_1 = require("./taxonomy");
const images_1 = require("./images");
const jobs_1 = require("./jobs");
const linkback_1 = require("./linkback");
const media = __importStar(require("./media"));
// The developer commands `tdkit check` calls (kit README, "The commands your integration
// provides"). They run as `npx tribunedesk <command>` in the Strapi project: development
// tools, not part of the admin.
async function inspect(articleId) {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    const rec = await (0, content_1.articles)().findOne({ where: { article_id: articleId.toLowerCase() } });
    if (!(rec === null || rec === void 0 ? void 0 : rec.document_id))
        return null;
    const draft = await (0, posts_1.getDraft)(t, rec.document_id);
    if (!draft)
        return null;
    const pub = await (0, posts_1.getPublished)(t, rec.document_id);
    const doc = pub || draft;
    const cover = (0, posts_1.getPath)(doc, t.fields.featuredImage);
    const author = (0, posts_1.getPath)(doc, t.fields.author);
    const label = pub && t.fields.aiProvenance ? (0, posts_1.getPath)(pub, t.fields.aiProvenance) : pub ? (_a = rec.state) === null || _a === void 0 ? void 0 : _a.ai_provenance : null;
    const terms = (0, taxonomy_1.termsOnPost)(s, t, doc);
    return {
        cms_post_id: rec.document_id,
        title: (_b = (0, posts_1.getPath)(doc, t.fields.title)) !== null && _b !== void 0 ? _b : null,
        html: (_c = (0, posts_1.getPath)(doc, t.fields.body)) !== null && _c !== void 0 ? _c : null,
        excerpt: (_d = (0, posts_1.getPath)(doc, t.fields.excerpt)) !== null && _d !== void 0 ? _d : null,
        status: pub ? 'published' : rec.scheduled_at ? 'scheduled' : 'draft',
        featured_image_url: cover ? await (0, images_1.absoluteFileUrl)(cover) : null,
        permalink: pub ? (0, posts_1.permalinkOf)(s, t, pub) : null,
        seo_title: (_e = (0, posts_1.getPath)(doc, t.fields.seoTitle)) !== null && _e !== void 0 ? _e : null,
        meta_description: (_f = (0, posts_1.getPath)(doc, t.fields.metaDescription)) !== null && _f !== void 0 ? _f : null,
        language: doc.locale || ((_g = rec.state) === null || _g === void 0 ? void 0 : _g.language) || null,
        author: (0, authors_1.authorName)(s, author) || null,
        read_more: await (0, content_1.readMoreOf)(s, t, rec.article_id),
        ai_provenance_jws: (_h = label === null || label === void 0 ? void 0 : label.jws) !== null && _h !== void 0 ? _h : null,
        categories: terms.categories.map((x) => x.name),
        tags: terms.tags.map((x) => x.name),
    };
}
// Publishes the post the way an editor does (the Document Service, so the publish hook
// runs), then sends the link back before exiting.
async function publishPost(articleId) {
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    const rec = await (0, content_1.articles)().findOne({ where: { article_id: articleId.toLowerCase() } });
    if (!(rec === null || rec === void 0 ? void 0 : rec.document_id))
        throw new Error(`No post for article ${articleId}.`);
    await (0, content_1.articles)().update({ where: { id: rec.id }, data: { scheduled_at: null } });
    await (0, posts_1.publish)(t, rec.document_id);
    await (0, linkback_1.afterPublished)([rec.document_id], { force: true });
    await (0, jobs_1.runDue)({ types: ['linkback'], where: { unique_key: `linkback:${rec.article_id}` } });
    return { published: rec.document_id };
}
async function run(argv) {
    const [command, ...args] = argv;
    switch (command) {
        case 'inspect':
            return inspect(args[0]);
        case 'publish':
            return publishPost(args[0]);
        case 'taxonomy-sync': {
            const r = await (0, taxonomy_1.fullRun)();
            if (!r.ok)
                throw new Error(r.message);
            return r;
        }
        case 'sync':
            return media.syncCycle();
        case 'media-inspect':
            return media.inspect(args[0]);
        case 'media-add':
            return media.addFile(args[0]);
        case 'media-edit':
            return media.editField(args[0], args[1], args.slice(2).join(' '));
        case 'media-delete':
            return media.deleteFile(args[0]);
        case 'reset':
            return media.reset();
        case 'jobs':
            return { ran: await (0, jobs_1.runDue)({}) };
        default:
            throw new Error(`Unknown command "${command}". Commands: inspect, publish, taxonomy-sync, sync, media-inspect, media-add, media-edit, media-delete, reset, jobs.`);
    }
}
const strapiInstance = () => (0, strapi_1.st)();
exports.strapiInstance = strapiInstance;
