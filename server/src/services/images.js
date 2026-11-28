"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.absoluteFileUrl = void 0;
exports.refreshImageHosts = refreshImageHosts;
exports.imageHosts = imageHosts;
exports.hostAllowed = hostAllowed;
exports.findExisting = findExisting;
exports.download = download;
exports.recordAsset = recordAsset;
const promises_1 = require("node:fs/promises");
const node_os_1 = require("node:os");
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const api_1 = require("./api");
const settings_1 = require("./settings");
const log_1 = require("./log");
// Images of deliveries (guide/1-article-delivery.md, "Where images come from";
// guide/complete-integration.md, "Images in detail").
const MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_TYPES = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
};
// `image_hosts` from GET /v3/cms/status, read once an hour; after a failed read the last
// list stays and the next try is in an hour (complete-integration.md, Background jobs).
async function refreshImageHosts(force = false) {
    var _a;
    const state = await (0, settings_1.getState)('image-hosts', { hosts: [], readAt: 0, triedAt: 0 });
    if (!force && Date.now() - state.triedAt < 3600000 && state.hosts.length)
        return state.hosts;
    state.triedAt = Date.now();
    try {
        const res = await (0, api_1.call)('GET', '/v3/cms/status', undefined, 5000);
        const hosts = (_a = res.json) === null || _a === void 0 ? void 0 : _a.image_hosts;
        if (res.status === 200 && Array.isArray(hosts) && hosts.length) {
            state.hosts = hosts.map((h) => h.toLowerCase());
            state.readAt = Date.now();
        }
        else {
            await (0, log_1.log)('delivery', `Could not read image_hosts (HTTP ${res.status}).`, { level: 'warn' });
        }
    }
    catch (error) {
        await (0, log_1.log)('delivery', `Could not read image_hosts: ${error.message}`, { level: 'warn' });
    }
    await (0, settings_1.setState)('image-hosts', state);
    return state.hosts;
}
async function imageHosts() {
    const state = await (0, settings_1.getState)('image-hosts', { hosts: [], readAt: 0, triedAt: 0 });
    if (state.hosts.length)
        return state.hosts;
    return refreshImageHosts(true);
}
function hostAllowed(url, hosts) {
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && hosts.includes(u.hostname.toLowerCase());
    }
    catch {
        return false;
    }
}
const fileQuery = () => (0, strapi_1.st)().db.query('plugin::upload.file');
const mediaQuery = () => (0, strapi_1.st)().db.query(models_1.UID.media);
const absoluteFileUrl = async (file) => {
    if (!(file === null || file === void 0 ? void 0 : file.url))
        return '';
    if (/^https?:\/\//.test(file.url))
        return file.url;
    const s = await (0, settings_1.getSettings)();
    return `${s.mediaBaseUrl || s.adminUrl}${file.url}`;
};
exports.absoluteFileUrl = absoluteFileUrl;
// "Find before you download", in the guide's order.
async function findExisting(image, hint) {
    const asset = image.asset_id || null;
    if (hint !== undefined && hint !== null && /^\d+$/.test(String(hint))) {
        const file = await fileQuery().findOne({ where: { id: Number(hint) } });
        if (file) {
            const rec = await mediaQuery().findOne({ where: { file_id: file.id } });
            const sameAsset = (rec === null || rec === void 0 ? void 0 : rec.asset_id) && asset && rec.asset_id === asset;
            const noAssetSameUrl = !(rec === null || rec === void 0 ? void 0 : rec.asset_id) && ((rec === null || rec === void 0 ? void 0 : rec.source_url) === image.url || (await (0, exports.absoluteFileUrl)(file)) === image.url);
            const sentByUs = rec && !rec.from_td && rec.send_state;
            if (sameAsset || noAssetSameUrl || sentByUs)
                return file;
        }
    }
    if (asset) {
        const rec = await mediaQuery().findOne({ where: { asset_id: asset } });
        const file = rec && (await fileQuery().findOne({ where: { id: rec.file_id } }));
        if (file)
            return file;
    }
    const bySource = await mediaQuery().findOne({ where: { source_url: image.url } });
    const file = bySource && (await fileQuery().findOne({ where: { id: bySource.file_id } }));
    if (file)
        return file;
    const s = await (0, settings_1.getSettings)();
    const base = s.mediaBaseUrl || s.adminUrl;
    if (base && image.url.startsWith(base)) {
        const own = await fileQuery().findOne({ where: { url: image.url.slice(base.length) } });
        if (own)
            return own;
    }
    return fileQuery().findOne({ where: { url: image.url } });
}
const slug = (text) => text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'image';
function fileNameOf(image, mime, fallbackTitle) {
    const ext = IMAGE_TYPES[mime] || 'jpg';
    const base = image.filename ? image.filename.replace(/\.[a-z0-9]+$/i, '') : fallbackTitle;
    return `${slug(base)}.${ext}`;
}
// Downloads within `timeoutMs` and puts the file into the media library, marked as coming
// from Tribune Desk so level 4 does not send it back as a new file.
async function download(image, hosts, timeoutMs, fallbackTitle) {
    if (!hostAllowed(image.url, hosts)) {
        return { ok: false, reason: 'host', message: `image host not allowed: ${safeHost(image.url)}` };
    }
    let dir = null;
    try {
        const res = await fetch(image.url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok)
            return { ok: false, reason: 'failed', message: `image download HTTP ${res.status}` };
        const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!mime.startsWith('image/'))
            return { ok: false, reason: 'failed', message: `not an image (${mime})` };
        const bytes = Buffer.from(await res.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_BYTES) {
            return { ok: false, reason: 'failed', message: 'image empty or over 25 MB' };
        }
        dir = await (0, promises_1.mkdtemp)(node_path_1.default.join((0, node_os_1.tmpdir)(), 'tribunedesk-'));
        const name = fileNameOf(image, mime, fallbackTitle);
        const filepath = node_path_1.default.join(dir, name);
        await (0, promises_1.writeFile)(filepath, bytes);
        const [file] = await strapi_1.internal.run({ reason: 'delivery' }, () => (0, strapi_1.st)()
            .plugin('upload')
            .service('upload')
            .upload({
            data: {
                fileInfo: {
                    name: image.title || name,
                    alternativeText: image.alt || '',
                    caption: image.caption || '',
                },
            },
            files: { filepath, originalFilename: name, mimetype: mime, size: bytes.length },
        }));
        await mediaQuery().create({
            data: {
                file_id: file.id,
                asset_id: image.asset_id || null,
                source_url: image.url,
                sha256: (0, node_crypto_1.createHash)('sha256').update(bytes).digest('hex'),
                from_td: true,
                versions: {},
                set_aside: {},
                deleted_in_td: false,
                created_at: new Date(),
            },
        });
        return { ok: true, file };
    }
    catch (error) {
        const cause = error === null || error === void 0 ? void 0 : error.cause;
        const detail = (cause === null || cause === void 0 ? void 0 : cause.code) || (cause === null || cause === void 0 ? void 0 : cause.message) || '';
        return { ok: false, reason: 'failed', message: `image download failed: ${error.message}${detail ? ` (${detail})` : ''}` };
    }
    finally {
        if (dir)
            await (0, promises_1.rm)(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}
const safeHost = (url) => {
    try {
        return new URL(url).host;
    }
    catch {
        return 'invalid address';
    }
};
// Records the asset id on a file we found (guide: "Record the asset_id on the file you
// found or downloaded").
async function recordAsset(fileId, image) {
    const rec = await mediaQuery().findOne({ where: { file_id: fileId } });
    if (!rec) {
        await mediaQuery().create({
            data: { file_id: fileId, asset_id: image.asset_id || null, source_url: image.url, from_td: false, versions: {}, set_aside: {}, deleted_in_td: false, created_at: new Date() },
        });
    }
    else if (image.asset_id && !rec.asset_id) {
        await mediaQuery().update({ where: { id: rec.id }, data: { asset_id: image.asset_id } });
    }
}
