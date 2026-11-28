"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mask = exports.secretsOf = exports.fromEnv = exports.DEFAULTS = void 0;
exports.readStored = readStored;
exports.getSettings = getSettings;
exports.saveSettings = saveSettings;
exports.getState = getState;
exports.setState = setState;
const strapi_1 = require("../strapi");
exports.DEFAULTS = {
    webhookSecret: '',
    cmsToken: '',
    apiBase: 'https://api.tribunedesk.com',
    siteUrl: '',
    adminUrl: '',
    permalinkPattern: '{siteUrl}/{slug}',
    contentType: 'api::article.article',
    fields: {
        title: 'title',
        slug: 'slug',
        excerpt: 'lead',
        body: 'content',
        featuredImage: 'cover',
        author: 'author',
        categories: 'category',
        tags: 'tags',
        seoTitle: 'seo.metaTitle',
        metaDescription: 'seo.metaDescription',
        focusKeyphrase: 'seo.keywords',
        aiProvenance: 'aiProvenance',
        socialExclude: 'noFacebook',
    },
    termNameField: 'name',
    authorNameField: 'name',
    authorEmailField: 'email',
    defaultAuthor: '',
    peopleMap: {},
    publishImmediately: false,
    ignorePublicationMode: false,
    teaserAsExcerpt: false,
    mediaEnabled: false,
    mediaFields: { alt: 'alternativeText', caption: 'caption', title: '' },
    mediaBaseUrl: '',
};
const ENV = {
    webhookSecret: 'TD_WEBHOOK_SECRET',
    cmsToken: 'TD_CMS_TOKEN',
    apiBase: 'TD_API_BASE',
    siteUrl: 'TD_SITE_URL',
    adminUrl: 'TD_ADMIN_URL',
    mediaBaseUrl: 'TD_MEDIA_BASE_URL',
};
const store = () => (0, strapi_1.st)().store({ type: 'plugin', name: 'tribunedesk' });
async function readStored() {
    return (await store().get({ key: 'settings' })) || {};
}
async function getSettings() {
    const stored = await readStored();
    const merged = {
        ...exports.DEFAULTS,
        ...stored,
        fields: { ...exports.DEFAULTS.fields, ...(stored.fields || {}) },
        mediaFields: { ...exports.DEFAULTS.mediaFields, ...(stored.mediaFields || {}) },
        peopleMap: { ...(stored.peopleMap || {}) },
    };
    for (const [key, name] of Object.entries(ENV)) {
        const value = process.env[name];
        if (value)
            merged[key] = value;
    }
    merged.apiBase = merged.apiBase.replace(/\/+$/, '');
    merged.siteUrl = merged.siteUrl.replace(/\/+$/, '');
    merged.adminUrl = (merged.adminUrl || defaultAdminUrl()).replace(/\/+$/, '');
    return merged;
}
function defaultAdminUrl() {
    const url = (0, strapi_1.st)().config.get('server.url');
    if (url && /^https?:\/\//.test(url))
        return url;
    const port = (0, strapi_1.st)().config.get('server.port', 1337);
    return `http://localhost:${port}`;
}
const fromEnv = (key) => Boolean(process.env[ENV[key]]);
exports.fromEnv = fromEnv;
// A secret may hold two values during a rotation (guide/1-article-delivery.md, Rotation).
const secretsOf = (s) => s.webhookSecret.split(/[\s,]+/).filter(Boolean);
exports.secretsOf = secretsOf;
async function saveSettings(input) {
    const stored = await readStored();
    const next = { ...stored, ...input };
    for (const key of ['webhookSecret', 'cmsToken']) {
        // An empty or masked value from the screen keeps the stored secret.
        if (input[key] === undefined || input[key] === '' || String(input[key]).includes('•')) {
            next[key] = stored[key] || '';
        }
    }
    if (input.fields)
        next.fields = { ...exports.DEFAULTS.fields, ...input.fields };
    await store().set({ key: 'settings', value: next });
}
async function getState(key, fallback) {
    var _a;
    const value = await store().get({ key });
    return (_a = value) !== null && _a !== void 0 ? _a : fallback;
}
async function setState(key, value) {
    await store().set({ key, value: value });
}
const mask = (value) => (value ? `${value.slice(0, 6)}••••••${value.slice(-2)}` : '');
exports.mask = mask;
