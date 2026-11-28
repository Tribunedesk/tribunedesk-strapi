"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.editUrlOf = exports.relationValue = void 0;
exports.target = target;
exports.attributeAt = attributeAt;
exports.getPath = getPath;
exports.populateOf = populateOf;
exports.getDraft = getDraft;
exports.getPublished = getPublished;
exports.setPath = setPath;
exports.uniqueSlug = uniqueSlug;
exports.create = create;
exports.updateDraft = updateDraft;
exports.publish = publish;
exports.fillPublic = fillPublic;
exports.permalinkOf = permalinkOf;
const strapi_1 = require("../strapi");
function target(s) {
    var _a, _b, _c;
    const ct = (0, strapi_1.st)().contentType(s.contentType);
    if (!ct)
        throw new Error(`The content type ${s.contentType} does not exist.`);
    if (!((_a = ct.options) === null || _a === void 0 ? void 0 : _a.draftAndPublish)) {
        throw new Error(`The content type ${s.contentType} must have Draft & Publish on.`);
    }
    const fields = {};
    for (const [key, path] of Object.entries(s.fields)) {
        if (path && attributeAt(ct, path))
            fields[key] = path;
    }
    return { uid: s.contentType, ct, fields, localized: Boolean((_c = (_b = ct.pluginOptions) === null || _b === void 0 ? void 0 : _b.i18n) === null || _c === void 0 ? void 0 : _c.localized) };
}
// `seo.metaTitle` reaches into a single component.
function attributeAt(ct, path) {
    var _a, _b, _c;
    const [head, sub] = path.split('.');
    const attr = (_a = ct.attributes) === null || _a === void 0 ? void 0 : _a[head];
    if (!attr)
        return undefined;
    if (!sub)
        return attr;
    if (attr.type !== 'component' || attr.repeatable)
        return undefined;
    return (_c = (_b = (0, strapi_1.st)().components[attr.component]) === null || _b === void 0 ? void 0 : _b.attributes) === null || _c === void 0 ? void 0 : _c[sub];
}
function getPath(doc, path) {
    var _a;
    if (!doc || !path)
        return undefined;
    const [head, sub] = path.split('.');
    return sub ? (_a = doc[head]) === null || _a === void 0 ? void 0 : _a[sub] : doc[head];
}
function populateOf(t) {
    const populate = {};
    for (const path of Object.values(t.fields)) {
        if (!path)
            continue;
        const head = path.split('.')[0];
        const attr = t.ct.attributes[head];
        if (['relation', 'media', 'component'].includes(attr === null || attr === void 0 ? void 0 : attr.type))
            populate[head] = true;
    }
    return populate;
}
const docs = (t) => (0, strapi_1.st)().documents(t.uid);
async function getDraft(t, documentId) {
    return docs(t).findOne({ documentId, status: 'draft', populate: populateOf(t) });
}
async function getPublished(t, documentId) {
    return docs(t).findOne({ documentId, status: 'published', populate: populateOf(t) });
}
// Writes the mapped values into a data object for the Document Service. A component path
// keeps the component's other values.
function setPath(t, data, current, key, value) {
    const path = t.fields[key];
    if (!path)
        return;
    const [head, sub] = path.split('.');
    if (!sub) {
        data[head] = value;
        return;
    }
    const base = data[head] || stripComponent(current === null || current === void 0 ? void 0 : current[head]) || {};
    data[head] = { ...base, [sub]: value };
}
function stripComponent(value) {
    if (!value || typeof value !== 'object')
        return null;
    const { id, __component, ...rest } = value;
    return rest;
}
const relationValue = (t, key, documentIds) => {
    const attr = attributeAt(t.ct, t.fields[key]);
    const many = ['manyToMany', 'oneToMany'].includes(attr === null || attr === void 0 ? void 0 : attr.relation);
    return { set: (many ? documentIds : documentIds.slice(0, 1)).map((documentId) => ({ documentId })) };
};
exports.relationValue = relationValue;
async function uniqueSlug(t, title) {
    var _a, _b;
    const path = t.fields.slug;
    if (!path || ((_a = t.ct.attributes[path]) === null || _a === void 0 ? void 0 : _a.type) !== 'uid')
        return undefined;
    const uid = (_b = (0, strapi_1.st)().plugin('content-manager')) === null || _b === void 0 ? void 0 : _b.service('uid');
    if (uid === null || uid === void 0 ? void 0 : uid.generateUIDField) {
        return uid.generateUIDField({ contentTypeUID: t.uid, field: path, data: { [t.ct.attributes[path].targetField || 'title']: title } });
    }
    return undefined;
}
async function create(t, data, locale) {
    return docs(t).create({ data, ...(locale ? { locale } : {}), populate: populateOf(t) });
}
async function updateDraft(t, documentId, data) {
    return docs(t).update({ documentId, data, populate: populateOf(t) });
}
async function publish(t, documentId) {
    return docs(t).publish({ documentId });
}
// A published post that gets a late featured image or empty SEO fields (the right column
// of guide/complete-integration.md, "What each send changes") is written on both rows
// without publishing the draft, which may hold an editor's unpublished changes.
async function fillPublic(t, documentId, data) {
    if (!Object.keys(data).length)
        return;
    const draft = await getDraft(t, documentId);
    const published = await getPublished(t, documentId);
    for (const row of [draft, published]) {
        if (!row)
            continue;
        await (0, strapi_1.st)().db.query(t.uid).update({ where: { id: row.id }, data: dbData(t, data, row) });
    }
}
// Turns Document Service data into database query data for fillPublic.
function dbData(t, data, row) {
    var _a;
    const out = {};
    for (const [key, value] of Object.entries(data)) {
        const attr = t.ct.attributes[key];
        if ((attr === null || attr === void 0 ? void 0 : attr.type) === 'component') {
            out[key] = ((_a = row[key]) === null || _a === void 0 ? void 0 : _a.id) ? { id: row[key].id, ...value } : value;
        }
        else {
            out[key] = value;
        }
    }
    return out;
}
function permalinkOf(s, t, doc) {
    if (!doc || !s.siteUrl)
        return null;
    const slug = getPath(doc, t.fields.slug) || doc.documentId;
    return s.permalinkPattern
        .replace('{siteUrl}', s.siteUrl)
        .replace('{slug}', encodeURIComponent(String(slug)))
        .replace('{documentId}', doc.documentId)
        .replace('{id}', String(doc.id));
}
// Built without the current user: there is none during a delivery
// (guide/1-article-delivery.md, "Fields of your answer", edit_url).
const editUrlOf = (s, t, documentId) => `${s.adminUrl}/admin/content-manager/collection-types/${t.uid}/${documentId}`;
exports.editUrlOf = editUrlOf;
