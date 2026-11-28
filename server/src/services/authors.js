"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.authorTarget = authorTarget;
exports.remember = remember;
exports.chooseAuthor = chooseAuthor;
exports.authorName = authorName;
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const posts_1 = require("./posts");
function authorTarget(t) {
    const path = t.fields.author;
    if (!path)
        return null;
    const attr = (0, posts_1.attributeAt)(t.ct, path);
    return (attr === null || attr === void 0 ? void 0 : attr.type) === 'relation' ? attr.target : null;
}
async function remember(people) {
    const q = (0, strapi_1.st)().db.query(models_1.UID.person);
    for (const p of people) {
        if (!(p === null || p === void 0 ? void 0 : p.id))
            continue;
        const data = { name: p.name || '', email: p.email || '', last_seen: new Date() };
        const row = await q.findOne({ where: { td_id: p.id } });
        if (row)
            await q.update({ where: { id: row.id }, data });
        else
            await q.create({ data: { td_id: p.id, ...data } }).catch(() => undefined);
    }
}
async function chooseAuthor(s, t, body) {
    const authorUid = authorTarget(t);
    if (!authorUid)
        return null;
    const docs = (0, strapi_1.st)().documents(authorUid);
    for (const person of [body.sent_by, body.author]) {
        if (!person)
            continue;
        const mapped = person.id ? s.peopleMap[person.id] : undefined;
        if (mapped && (await docs.findOne({ documentId: mapped })))
            return mapped;
        if (person.email && s.authorEmailField && (0, strapi_1.st)().contentType(authorUid).attributes[s.authorEmailField]) {
            const match = await docs.findFirst({ filters: { [s.authorEmailField]: { $eqi: person.email } } });
            if (match)
                return match.documentId;
        }
    }
    if (s.defaultAuthor && (await docs.findOne({ documentId: s.defaultAuthor })))
        return s.defaultAuthor;
    return null;
}
function authorName(s, author) {
    if (!author)
        return '';
    return String(author[s.authorNameField] || author.documentId || '');
}
