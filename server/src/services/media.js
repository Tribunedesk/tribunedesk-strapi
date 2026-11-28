"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TD_FIELD_NAMES = void 0;
exports.registerMediaHooks = registerMediaHooks;
exports.startResync = startResync;
exports.confirmResync = confirmResync;
exports.resyncState = resyncState;
exports.listHeld = listHeld;
exports.decideHeld = decideHeld;
exports.syncCycle = syncCycle;
exports.inspect = inspect;
exports.addFile = addFile;
exports.editField = editField;
exports.deleteFile = deleteFile;
exports.reset = reset;
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:fs/promises");
const node_os_1 = require("node:os");
const node_path_1 = __importDefault(require("node:path"));
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const api_1 = require("./api");
const settings_1 = require("./settings");
const lock_1 = require("./lock");
const log_1 = require("./log");
const images_1 = require("./images");
const sanitize_1 = require("../lib/sanitize");
const TD_FIELDS = ['title', 'alt', 'caption', 'description'];
const REFUSED_FINAL = ['collage', 'screenshot', 'graphic', 'import_failed'];
const RECHECK_DAYS = 3;
const MAX_ATTEMPTS = 5;
const EMPTY = { cursor: null, polled: false, stuck: null, resync: null, settings: null, lastPull: 0 };
const files = () => (0, strapi_1.st)().db.query('plugin::upload.file');
const media = () => (0, strapi_1.st)().db.query(models_1.UID.media);
const edits = () => (0, strapi_1.st)().db.query(models_1.UID.mediaEdit);
const deletions = () => (0, strapi_1.st)().db.query(models_1.UID.mediaDeletion);
const upload = () => (0, strapi_1.st)().plugin('upload').service('upload');
const readState = () => (0, settings_1.getState)('media-state', { ...EMPTY });
const writeState = (s) => (0, settings_1.setState)('media-state', s);
// The mapping of Tribune Desk fields to Strapi file attributes (settings: alt, caption,
// title); `description` has no attribute in Strapi's media library.
function fieldMap(s) {
    const out = {};
    if (s.mediaFields.alt)
        out.alt = s.mediaFields.alt;
    if (s.mediaFields.caption)
        out.caption = s.mediaFields.caption;
    if (s.mediaFields.title)
        out.title = s.mediaFields.title;
    return out;
}
const isImage = (file) => typeof (file === null || file === void 0 ? void 0 : file.mime) === 'string' && file.mime.startsWith('image/');
const sha256 = (bytes) => (0, node_crypto_1.createHash)('sha256').update(bytes).digest('hex');
// The sha256 of the bytes Strapi stored (it may re-encode an upload).
async function storedSha(file) {
    try {
        if (file.url && !/^https?:\/\//.test(file.url)) {
            const local = node_path_1.default.join((0, strapi_1.st)().dirs.static.public, file.url);
            return sha256(await (0, promises_1.readFile)(local));
        }
        const res = await fetch(await (0, images_1.absoluteFileUrl)(file), { signal: AbortSignal.timeout(30000) });
        return res.ok ? sha256(Buffer.from(await res.arrayBuffer())) : null;
    }
    catch {
        return null;
    }
}
// --- Watching editors' changes -----------------------------------------------------------
function registerMediaHooks(strapi) {
    const previous = new Map();
    strapi.db.lifecycles.subscribe({
        models: ['plugin::upload.file'],
        async beforeUpdate(event) {
            var _a, _b;
            if ((0, strapi_1.isInternal)())
                return;
            const id = (_b = (_a = event.params) === null || _a === void 0 ? void 0 : _a.where) === null || _b === void 0 ? void 0 : _b.id;
            if (id)
                previous.set(Number(id), await files().findOne({ where: { id } }));
        },
        async afterUpdate(event) {
            var _a, _b, _c;
            const id = Number((_a = event.result) === null || _a === void 0 ? void 0 : _a.id);
            const before = previous.get(id);
            previous.delete(id);
            if ((0, strapi_1.isInternal)() || !before)
                return;
            const s = await (0, settings_1.getSettings)();
            if (!s.mediaEnabled)
                return;
            for (const [field, attr] of Object.entries(fieldMap(s))) {
                if (((_b = before[attr]) !== null && _b !== void 0 ? _b : '') !== ((_c = event.result[attr]) !== null && _c !== void 0 ? _c : ''))
                    await queueEdit(id, field);
            }
        },
        async afterCreate(event) {
            if ((0, strapi_1.isInternal)())
                return;
            const s = await (0, settings_1.getSettings)();
            if (!s.mediaEnabled || !isImage(event.result))
                return;
            // Only files added after level 4 was turned on are sent as new (guide 4, Sending new files).
            await media().create({
                data: { file_id: event.result.id, from_td: false, send_state: 'new', versions: {}, set_aside: {}, deleted_in_td: false, created_at: new Date() },
            }).catch(() => undefined);
        },
        async beforeDelete(event) {
            var _a, _b;
            if ((0, strapi_1.isInternal)())
                return;
            const id = (_b = (_a = event.params) === null || _a === void 0 ? void 0 : _a.where) === null || _b === void 0 ? void 0 : _b.id;
            if (!id)
                return;
            const rec = await media().findOne({ where: { file_id: id } });
            if (!rec)
                return;
            if (rec.asset_id || rec.send_state === 'sent' || rec.from_td) {
                await deletions().create({ data: { cms_media_id: String(id), deleted_at: new Date() } }).catch(() => undefined);
            }
            await media().delete({ where: { id: rec.id } });
            await edits().deleteMany({ where: { file_id: id } });
        },
    });
}
async function queueEdit(fileId, field) {
    const row = await edits().findOne({ where: { file_id: fileId, field } });
    if (row)
        await edits().update({ where: { id: row.id }, data: { changed_at: new Date() } });
    else
        await edits().create({ data: { file_id: fileId, field, changed_at: new Date() } }).catch(() => undefined);
}
// --- The sync cycle (guide 4, The sync cycle) --------------------------------------------
async function readSettings(state) {
    const res = await (0, api_1.call)('GET', '/v3/cms/settings');
    if (res.status === 200)
        state.settings = res.json;
}
async function setLocal(fileId, attr, value) {
    await strapi_1.internal.run({ reason: 'media-feed' }, () => upload().updateFileInfo(fileId, { [attr]: value }));
}
async function download(url) {
    // A signed link to storage: a plain GET, no token (guide 4, Taking files from Tribune Desk).
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60000) });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length)
        throw new Error('empty file');
    if (bytes.length > 25 * 1024 * 1024)
        throw new Error('over 25 MB');
    return bytes;
}
async function addFromBytes(bytes, name, mime, info) {
    const dir = await (0, promises_1.mkdtemp)(node_path_1.default.join((0, node_os_1.tmpdir)(), 'tribunedesk-'));
    try {
        const filepath = node_path_1.default.join(dir, name);
        await (0, promises_1.writeFile)(filepath, bytes);
        const [file] = await strapi_1.internal.run({ reason: 'media-feed' }, () => upload().upload({ data: { fileInfo: info }, files: { filepath, originalFilename: name, mimetype: mime, size: bytes.length } }));
        return file;
    }
    finally {
        await (0, promises_1.rm)(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}
function textsFor(s, change) {
    const map = fieldMap(s);
    const info = {};
    const versions = {};
    for (const f of change.fields || []) {
        const attr = map[f.field];
        if (attr)
            info[attr] = (0, sanitize_1.plainText)(f.value);
        if (typeof f.version === 'number')
            versions[f.field] = f.version;
    }
    return { info, versions };
}
async function applyNewAsset(s, change) {
    var _a;
    if (await media().findOne({ where: { asset_id: change.asset_id } }))
        return true;
    let file = null;
    let rec = null;
    // A file we already hold (from an article delivery) and that is not paired yet.
    if (change.sha256) {
        rec = await media().findOne({ where: { sha256: change.sha256, asset_id: { $null: true } } });
        file = rec && (await files().findOne({ where: { id: rec.file_id } }));
    }
    const { info, versions } = textsFor(s, change);
    if (!file) {
        let bytes;
        try {
            bytes = await download(change.file_url);
        }
        catch (error) {
            await (0, log_1.log)('media', `New file ${change.asset_id} not downloaded: ${error.message}`, { level: 'warn' });
            return false;
        }
        if (change.sha256 && sha256(bytes) !== change.sha256) {
            await (0, log_1.log)('media', `New file ${change.asset_id}: the checksum does not match.`, { level: 'warn' });
            return false;
        }
        const ext = (change.mime_type || 'image/jpeg').split('/')[1] || 'jpg';
        const name = change.filename || `${change.asset_id}.${ext}`;
        file = await addFromBytes(bytes, name, change.mime_type || 'image/jpeg', info);
        const stored = await storedSha(file);
        rec = await media().create({
            data: { file_id: file.id, asset_id: null, sha256: stored, from_td: true, versions, set_aside: {}, deleted_in_td: false, created_at: new Date() },
        });
    }
    const reencoded = Boolean(change.sha256 && rec.sha256 && rec.sha256 !== change.sha256);
    const res = await (0, api_1.call)('POST', `/v3/cms/media/${change.asset_id}/link`, {
        cms_media_id: String(file.id),
        file_url: await (0, images_1.absoluteFileUrl)(file),
        reencoded,
    });
    if (res.status === 200) {
        await media().update({ where: { id: rec.id }, data: { asset_id: change.asset_id, versions: { ...(rec.versions || {}), ...versions } } });
        await (0, log_1.log)('media', `Took file ${change.asset_id} from Tribune Desk as #${file.id}.`);
        return true;
    }
    if ((0, api_1.isRetryable)(res.status))
        return false;
    // 404, 409, 422 do not clear by repeating: the file stays usable here, unpaired.
    await (0, log_1.log)('media', `Linking ${change.asset_id} answered HTTP ${res.status} (${((_a = res.json) === null || _a === void 0 ? void 0 : _a.code) || ''}).`, { level: 'warn' });
    return true;
}
async function applyFields(s, change, keepNonEmpty) {
    var _a;
    const fileId = Number(change.cms_media_id);
    const rec = Number.isFinite(fileId) ? await media().findOne({ where: { file_id: fileId } }) : null;
    const file = rec && (await files().findOne({ where: { id: fileId } }));
    if (!rec || !file)
        return; // A file we do not hold: ignore (guide 4, What arrives).
    const map = fieldMap(s);
    const versions = { ...(rec.versions || {}) };
    const setAside = { ...(rec.set_aside || {}) };
    for (const f of change.fields || []) {
        const attr = map[f.field];
        const held = versions[f.field];
        if (typeof held === 'number' && f.version < held)
            continue;
        // Edited here and not sent yet: neither apply nor take the version.
        if (await edits().findOne({ where: { file_id: fileId, field: f.field } })) {
            setAside[f.field] = f.value;
            continue;
        }
        versions[f.field] = f.version;
        if (!attr)
            continue;
        const local = String((_a = file[attr]) !== null && _a !== void 0 ? _a : '');
        if (keepNonEmpty && local.trim())
            continue;
        if (local !== f.value)
            await setLocal(fileId, attr, f.value);
    }
    await media().update({ where: { id: rec.id }, data: { versions, set_aside: setAside } });
}
async function applyChange(s, state, change) {
    var _a, _b;
    switch (change.kind) {
        case 'new_asset':
            return applyNewAsset(s, change);
        case 'fields':
            await applyFields(s, change, Boolean((_b = (_a = state.settings) === null || _a === void 0 ? void 0 : _a.options) === null || _b === void 0 ? void 0 : _b.keep_nonempty_td_to_cms));
            return true;
        case 'settings':
            await readSettings(state);
            // A refusal by the settings is not remembered: send those files again.
            await media().updateMany({ where: { send_state: 'rejected' }, data: { send_state: 'new' } });
            return true;
        case 'deleted':
        case 'restored': {
            const fileId = Number(change.cms_media_id);
            const rec = Number.isFinite(fileId) ? await media().findOne({ where: { file_id: fileId } }) : null;
            if (rec)
                await media().update({ where: { id: rec.id }, data: { deleted_in_td: change.kind === 'deleted' } });
            return true;
        }
        default:
            return true; // Kinds we do not know are skipped.
    }
}
async function pull(s, state) {
    var _a, _b, _c, _d;
    for (;;) {
        const query = state.polled && state.cursor ? `?cursor=${encodeURIComponent(state.cursor)}&limit=100` : '?limit=100';
        const res = await (0, api_1.call)('GET', `/v3/cms/changes${query}`);
        if (res.status === 410)
            return 'expired';
        if (res.status === 409)
            return 'disabled';
        if (res.status !== 200) {
            await (0, log_1.log)('media', `GET /changes answered HTTP ${res.status}.`, { level: 'warn' });
            return 'stopped';
        }
        if (!state.polled) {
            state.polled = true;
            if (!state.settings)
                await readSettings(state);
        }
        const changes = ((_a = res.json) === null || _a === void 0 ? void 0 : _a.changes) || [];
        let last = state.cursor;
        for (const change of changes) {
            const done = await applyChange(s, state, change);
            if (!done) {
                // Stop here and keep the cursor before it; give up after a few attempts
                // (guide 4, A change you cannot apply).
                const attempts = state.stuck && state.stuck.cursor === change.cursor ? state.stuck.attempts + 1 : 1;
                if (attempts < MAX_ATTEMPTS) {
                    state.stuck = { cursor: change.cursor, attempts };
                    state.cursor = last;
                    return 'stopped';
                }
                await (0, log_1.log)('media', `Moved past a change that failed ${attempts} times.`, { level: 'warn' });
            }
            state.stuck = null;
            last = change.cursor;
            state.cursor = last;
            await writeState(state);
        }
        state.cursor = (_c = (_b = res.json) === null || _b === void 0 ? void 0 : _b.next_cursor) !== null && _c !== void 0 ? _c : state.cursor;
        await writeState(state);
        if (!((_d = res.json) === null || _d === void 0 ? void 0 : _d.has_more))
            return 'ok';
    }
}
// --- Pushing our changes -------------------------------------------------------------
async function pushNewFiles(s) {
    var _a, _b, _c;
    const since = Date.now() - RECHECK_DAYS * 86400000;
    const rows = await media().findMany({
        where: {
            from_td: false,
            $or: [{ send_state: 'new' }, { send_state: 'sent', asset_id: { $null: true }, first_sent_at: { $gte: new Date(since) } }],
        },
        limit: 100,
    });
    if (!rows.length)
        return;
    const items = [];
    const byId = new Map();
    for (const rec of rows) {
        const file = await files().findOne({ where: { id: rec.file_id } });
        if (!file)
            continue;
        const map = fieldMap(s);
        const fields = Object.entries(map)
            .filter(([, attr]) => { var _a; return String((_a = file[attr]) !== null && _a !== void 0 ? _a : '').trim(); })
            .map(([field, attr]) => ({ field, value: (0, sanitize_1.plainText)(file[attr]).slice(0, 5000), changed_at: new Date(file.updatedAt).toISOString() }));
        items.push({
            cms_media_id: String(file.id),
            file_url: await (0, images_1.absoluteFileUrl)(file),
            width: (_a = file.width) !== null && _a !== void 0 ? _a : null,
            height: (_b = file.height) !== null && _b !== void 0 ? _b : null,
            mime_type: file.mime,
            created_at: new Date(file.createdAt).toISOString(),
            ...(fields.length ? { fields } : {}),
        });
        byId.set(String(file.id), rec);
    }
    if (!items.length)
        return;
    const res = await (0, api_1.call)('POST', '/v3/cms/media', { items });
    if (res.status !== 200) {
        await (0, log_1.log)('media', `POST /media answered HTTP ${res.status}.`, { level: 'warn' });
        return;
    }
    for (const r of ((_c = res.json) === null || _c === void 0 ? void 0 : _c.results) || []) {
        const rec = byId.get(r.id);
        if (!rec)
            continue;
        const data = { first_sent_at: rec.first_sent_at || new Date() };
        if (r.asset_id)
            data.asset_id = r.asset_id;
        if (r.status === 'rejected') {
            data.send_state = REFUSED_FINAL.includes(r.reason) ? 'refused' : 'rejected';
            data.send_reason = r.reason || null;
        }
        else {
            data.send_state = 'sent';
        }
        await media().update({ where: { id: rec.id }, data });
    }
}
async function pushEdits(s) {
    var _a, _b;
    const map = fieldMap(s);
    const queued = await edits().findMany({ orderBy: { id: 'asc' }, limit: 500 });
    const byFile = new Map();
    for (const e of queued)
        byFile.set(e.file_id, [...(byFile.get(e.file_id) || []), e]);
    const items = [];
    const recs = new Map();
    for (const [fileId, list] of byFile) {
        const rec = await media().findOne({ where: { file_id: fileId } });
        const file = await files().findOne({ where: { id: fileId } });
        if (!file || !rec) {
            await edits().deleteMany({ where: { file_id: fileId } });
            continue;
        }
        if (!rec.asset_id)
            continue; // not paired yet: kept for later
        const fields = list
            .filter((e) => map[e.field])
            .map((e) => {
            var _a, _b, _c;
            return ({
                field: e.field,
                value: (0, sanitize_1.plainText)((_a = file[map[e.field]]) !== null && _a !== void 0 ? _a : '').slice(0, 5000),
                base_version: (_c = (_b = rec.versions) === null || _b === void 0 ? void 0 : _b[e.field]) !== null && _c !== void 0 ? _c : 1,
                changed_at: new Date(e.changed_at).toISOString(),
            });
        });
        if (!fields.length)
            continue;
        items.push({ cms_media_id: String(fileId), fields });
        recs.set(String(fileId), rec);
        if (items.length >= 100)
            break;
    }
    if (!items.length)
        return;
    const res = await (0, api_1.call)('POST', '/v3/cms/media/fields', { items });
    if (res.status !== 200) {
        await (0, log_1.log)('media', `POST /media/fields answered HTTP ${res.status}.`, { level: 'warn' });
        return;
    }
    if ((_a = res.json) === null || _a === void 0 ? void 0 : _a.held_batch_id) {
        await (0, log_1.log)('media', `Tribune Desk held a batch of field changes (${res.json.held_batch_id}); an operator decides it.`, { level: 'warn' });
    }
    for (const r of ((_b = res.json) === null || _b === void 0 ? void 0 : _b.results) || []) {
        const rec = recs.get(r.id);
        if (!rec)
            continue;
        if (r.status === 'unknown')
            continue; // keep and send again later
        const versions = { ...(rec.versions || {}) };
        const setAside = { ...(rec.set_aside || {}) };
        for (const f of r.fields || []) {
            if (['ok', 'unchanged', 'conflict'].includes(f.status) && typeof f.version === 'number')
                versions[f.field] = f.version;
            if (f.status === 'conflict' && typeof f.winning_value === 'string' && map[f.field]) {
                await setLocal(rec.file_id, map[f.field], f.winning_value);
            }
            delete setAside[f.field];
            await edits().deleteMany({ where: { file_id: rec.file_id, field: f.field } });
        }
        await media().update({ where: { id: rec.id }, data: { versions, set_aside: setAside } });
    }
}
async function pushDeletions() {
    var _a;
    const rows = await deletions().findMany({ orderBy: { id: 'asc' }, limit: 100 });
    if (!rows.length)
        return;
    const res = await (0, api_1.call)('POST', '/v3/cms/media/deletions', {
        items: rows.map((r) => ({ cms_media_id: r.cms_media_id, deleted_at: new Date(r.deleted_at).toISOString() })),
    });
    if (res.status !== 200)
        return;
    const keepUntil = Date.now() - RECHECK_DAYS * 86400000;
    for (const r of ((_a = res.json) === null || _a === void 0 ? void 0 : _a.results) || []) {
        const row = rows.find((x) => x.cms_media_id === r.id);
        if (!row)
            continue;
        if (r.status !== 'unknown' || new Date(row.deleted_at).getTime() < keepUntil) {
            await deletions().delete({ where: { id: row.id } });
        }
    }
}
// --- Historical import (guide 4, Historical import) ----------------------------------------
async function answerBackfill(s) {
    var _a, _b, _c;
    const res = await (0, api_1.call)('GET', '/v3/cms/backfill/requests');
    if (res.status !== 200)
        return;
    for (const req of ((_a = res.json) === null || _a === void 0 ? void 0 : _a.items) || []) {
        const f = req.filters || {};
        const where = { mime: { $startsWith: 'image/' } };
        if (f.date_from)
            where.createdAt = { ...(where.createdAt || {}), $gte: new Date(f.date_from) };
        if (f.date_to)
            where.createdAt = { ...(where.createdAt || {}), $lte: new Date(f.date_to) };
        if (Array.isArray(f.mime_types) && f.mime_types.length)
            where.mime = { $in: f.mime_types };
        if (f.min_width)
            where.width = { $gte: f.min_width };
        const candidates = await files().findMany({ where, orderBy: { createdAt: 'desc' }, limit: 5000 });
        const own = [];
        for (const file of candidates) {
            const rec = await media().findOne({ where: { file_id: file.id } });
            if ((rec === null || rec === void 0 ? void 0 : rec.from_td) || (rec === null || rec === void 0 ? void 0 : rec.asset_id))
                continue;
            own.push({
                cms_media_id: String(file.id),
                file_url: await (0, images_1.absoluteFileUrl)(file),
                width: (_b = file.width) !== null && _b !== void 0 ? _b : null,
                height: (_c = file.height) !== null && _c !== void 0 ? _c : null,
                mime_type: file.mime,
                created_at: new Date(file.createdAt).toISOString(),
                ...(file.caption ? { caption: (0, sanitize_1.plainText)(file.caption) } : {}),
            });
        }
        const pages = own.length ? Array.from({ length: Math.ceil(own.length / 1000) }, (_, i) => own.slice(i * 1000, i * 1000 + 1000)) : [[]];
        for (const [i, items] of pages.entries()) {
            const page = await (0, api_1.call)('POST', `/v3/cms/backfill/requests/${req.id}/pages`, { items, is_last: i === pages.length - 1 }, 60000);
            if (page.status === 409)
                break; // closed or paused: the end of this request
            if (page.status !== 200) {
                await (0, log_1.log)('media', `Historical import page answered HTTP ${page.status}.`, { level: 'warn' });
                break;
            }
        }
        await (0, log_1.log)('media', `Answered historical import request ${req.id} with ${own.length} file(s).`);
    }
}
// --- Resync after an expired cursor (guide 4, Cursors and expiry) ------------------------
async function currentValues(s) {
    const map = fieldMap(s);
    const items = [];
    for (const rec of await media().findMany({ where: { asset_id: { $notNull: true } } })) {
        const file = await files().findOne({ where: { id: rec.file_id } });
        if (!file)
            continue;
        const fields = Object.entries(map).map(([field, attr]) => { var _a; return ({ field, value: (0, sanitize_1.plainText)((_a = file[attr]) !== null && _a !== void 0 ? _a : '') }); });
        items.push({ cms_media_id: String(file.id), fields });
    }
    return items;
}
async function startResync(direction = 'td_to_cms') {
    var _a;
    const s = await (0, settings_1.getSettings)();
    const state = await readState();
    let items = await currentValues(s);
    if (direction === 'cms_to_td') {
        // Leave out empty fields, or they would clear Tribune Desk's.
        items = items.map((i) => ({ ...i, fields: i.fields.filter((f) => f.value.trim()) })).filter((i) => i.fields.length);
    }
    const pages = items.length ? Array.from({ length: Math.ceil(items.length / 100) }, (_, i) => items.slice(i * 100, i * 100 + 100)) : [[]];
    let resyncId = null;
    let last = null;
    for (const [i, page] of pages.entries()) {
        const res = await (0, api_1.call)('POST', '/v3/cms/resync', { direction, items: page, is_last: i === pages.length - 1, ...(resyncId ? { resync_id: resyncId } : {}) });
        if (res.status !== 200) {
            await (0, log_1.log)('media', `Resync preview answered HTTP ${res.status}.`, { level: 'warn' });
            return { ok: false, status: res.status };
        }
        resyncId = res.json.resync_id;
        last = res.json;
    }
    state.resync = { id: resyncId, status: (last === null || last === void 0 ? void 0 : last.status) || 'ready', differences: (_a = last === null || last === void 0 ? void 0 : last.differences) !== null && _a !== void 0 ? _a : 0, direction, expires_at: last === null || last === void 0 ? void 0 : last.expires_at };
    await writeState(state);
    await (0, log_1.log)('media', `Resync preview ${direction} ready: ${state.resync.differences} difference(s); an operator confirms it.`, { level: 'warn' });
    return { ok: true, resync: state.resync };
}
async function confirmResync() {
    var _a, _b, _c;
    const state = await readState();
    if (!((_a = state.resync) === null || _a === void 0 ? void 0 : _a.id))
        return { ok: false, message: 'No resync preview is open.' };
    const res = await (0, api_1.call)('POST', '/v3/cms/resync', { resync_id: state.resync.id, confirm: true });
    if (res.status !== 200) {
        if (res.status === 409) {
            state.resync = null;
            await writeState(state);
        }
        return { ok: false, status: res.status, code: (_b = res.json) === null || _b === void 0 ? void 0 : _b.code };
    }
    state.cursor = res.json.cursor;
    state.polled = true;
    state.resync = null;
    await writeState(state);
    await (0, log_1.log)('media', `Resync confirmed (${res.json.status}); the sync resumes from its cursor.`);
    return { ok: true, status: res.json.status, held_batch_id: (_c = res.json.held_batch_id) !== null && _c !== void 0 ? _c : null };
}
async function resyncState() {
    return { resync: (await readState()).resync };
}
async function listHeld() {
    const res = await (0, api_1.call)('GET', '/v3/cms/held');
    return res.status === 200 ? res.json : { items: [], error: res.status };
}
// The operator's decision; the sync itself never decides a held batch.
async function decideHeld(heldId, decision) {
    if (!heldId || !['send', 'discard'].includes(decision))
        return { ok: false, message: 'held_id and decision are required.' };
    const res = await (0, api_1.call)('POST', `/v3/cms/held/${encodeURIComponent(heldId)}/decision`, { decision });
    await (0, log_1.log)('media', `Held batch ${heldId}: ${decision} (HTTP ${res.status}).`);
    return { ok: res.status === 200, status: res.status, body: res.json };
}
// --- One whole cycle ---------------------------------------------------------------------
async function syncCycle(opts = {}) {
    const s = await (0, settings_1.getSettings)();
    if (!s.mediaEnabled)
        return { ok: false, message: 'The media library sync is off in the settings.' };
    const result = await (0, lock_1.withLock)('media-sync', 0, 10 * 60000, async () => {
        const state = await readState();
        const out = {};
        if (opts.pull !== false && !state.resync) {
            const pulled = await pull(s, state);
            state.lastPull = Date.now();
            await writeState(state);
            out.pull = pulled;
            if (pulled === 'expired') {
                // Send the unsent edits first, then a td_to_cms preview for a person to confirm.
                await pushEdits(s);
                await startResync('td_to_cms');
                return { ...out, resync: 'preview started' };
            }
            if (pulled === 'disabled')
                return out;
        }
        await pushNewFiles(s);
        await pushEdits(s);
        await pushDeletions();
        if (opts.pull !== false)
            await answerBackfill(s);
        return out;
    });
    return result.ok ? result.value : { ok: false, message: 'Another sync is running.' };
}
// --- Developer commands for tdkit check --levels 4 -----------------------------------------
async function inspect(cmsMediaId) {
    var _a, _b;
    const s = await (0, settings_1.getSettings)();
    const fileId = Number(cmsMediaId);
    const file = Number.isFinite(fileId) ? await files().findOne({ where: { id: fileId } }) : null;
    if (!file)
        return null;
    const rec = await media().findOne({ where: { file_id: fileId } });
    const fields = {};
    for (const [field, attr] of Object.entries(fieldMap(s)))
        fields[field] = String((_a = file[attr]) !== null && _a !== void 0 ? _a : '');
    return {
        cms_media_id: String(file.id),
        asset_id: (_b = rec === null || rec === void 0 ? void 0 : rec.asset_id) !== null && _b !== void 0 ? _b : null,
        sha256: (rec === null || rec === void 0 ? void 0 : rec.sha256) || (await storedSha(file)),
        fields,
        deleted_in_td: Boolean(rec === null || rec === void 0 ? void 0 : rec.deleted_in_td),
    };
}
async function addFile(filePath) {
    const bytes = await (0, promises_1.readFile)(filePath);
    const name = node_path_1.default.basename(filePath);
    const ext = node_path_1.default.extname(name).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const info = await (0, promises_1.stat)(filePath);
    const [file] = await upload().upload({
        data: { fileInfo: { name } },
        files: { filepath: filePath, originalFilename: name, mimetype: mime, size: info.size },
    });
    const rec = await media().findOne({ where: { file_id: file.id } });
    if (rec && !rec.sha256)
        await media().update({ where: { id: rec.id }, data: { sha256: await storedSha(file) } });
    return { cms_media_id: String(file.id) };
}
async function editField(cmsMediaId, field, value) {
    const s = await (0, settings_1.getSettings)();
    const attr = fieldMap(s)[field];
    if (!attr)
        throw new Error(`The field ${field} is not mapped.`);
    await upload().updateFileInfo(Number(cmsMediaId), { [attr]: value });
    return { ok: true };
}
async function deleteFile(cmsMediaId) {
    const file = await files().findOne({ where: { id: Number(cmsMediaId) } });
    if (!file)
        return { ok: true };
    await upload().remove(file);
    return { ok: true };
}
async function reset() {
    await (0, settings_1.setState)('media-state', { ...EMPTY });
    await media().deleteMany({ where: {} });
    await edits().deleteMany({ where: {} });
    await deletions().deleteMany({ where: {} });
    return { ok: true };
}
exports.TD_FIELD_NAMES = TD_FIELDS;
