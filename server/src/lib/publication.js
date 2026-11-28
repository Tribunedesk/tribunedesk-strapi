"use strict";
// The publication mode of a delivery (guide/1-article-delivery.md, "Publication mode";
// guide/complete-integration.md, "Publication state and dates").
Object.defineProperty(exports, "__esModule", { value: true });
exports.UUID = void 0;
exports.requestedMode = requestedMode;
exports.answerOf = answerOf;
exports.isOlder = isOlder;
const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;
function requestedMode(publication, ignorePublicationMode, now = new Date()) {
    if (!publication || typeof publication !== 'object')
        return { mode: 'none' };
    const { mode, at } = publication;
    if (mode === 'draft')
        return { mode: 'draft' };
    if (mode !== 'publish' && mode !== 'schedule')
        return { mode: 'none' };
    // The site may keep Tribune Desk from publishing: publish and schedule then count as a
    // missing publication.
    if (ignorePublicationMode)
        return { mode: 'none' };
    if (mode === 'publish')
        return { mode: 'publish' };
    // An `at` without an offset, or one we cannot read, is ignored like an unknown field.
    if (typeof at !== 'string' || !OFFSET.test(at.trim()))
        return { mode: 'none' };
    const when = new Date(at);
    if (Number.isNaN(when.getTime()))
        return { mode: 'none' };
    // An `at` already past is published now.
    if (when.getTime() <= now.getTime())
        return { mode: 'publish' };
    return { mode: 'schedule', at: when };
}
function answerOf(state) {
    if (state.status === 'draft')
        return { status: 'draft', at: null };
    return { status: state.status, at: state.at.toISOString() };
}
// Is the first `sent_at` older than the second? Unreadable times never count as older.
function isOlder(sentAt, stored) {
    if (typeof sentAt !== 'string' || typeof stored !== 'string')
        return false;
    const a = Date.parse(sentAt);
    const b = Date.parse(stored);
    return !Number.isNaN(a) && !Number.isNaN(b) && a < b;
}
exports.UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
