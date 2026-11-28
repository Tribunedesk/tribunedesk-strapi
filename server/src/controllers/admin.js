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
const settings_1 = require("../services/settings");
const api_1 = require("../services/api");
const log_1 = require("../services/log");
const images_1 = require("../services/images");
const jobs_1 = require("../services/jobs");
const linkback_1 = require("../services/linkback");
const taxonomy_1 = require("../services/taxonomy");
const hooks_1 = require("../services/hooks");
const models_1 = require("../models");
const media = __importStar(require("../services/media"));
const KEYS = [
    'webhookSecret', 'cmsToken', 'apiBase', 'siteUrl', 'adminUrl', 'permalinkPattern', 'contentType',
    'fields', 'termNameField', 'authorNameField', 'authorEmailField', 'defaultAuthor', 'peopleMap',
    'publishImmediately', 'ignorePublicationMode', 'teaserAsExcerpt', 'mediaEnabled', 'mediaFields', 'mediaBaseUrl',
];
const pick = (body) => {
    const out = {};
    for (const k of KEYS)
        if ((body === null || body === void 0 ? void 0 : body[k]) !== undefined)
            out[k] = body[k];
    return out;
};
exports.default = {
    async getSettings(ctx) {
        const s = await (0, settings_1.getSettings)();
        const prefix = strapi.config.get('api.rest.prefix', '/api');
        ctx.body = {
            settings: { ...s, webhookSecret: (0, settings_1.mask)(s.webhookSecret), cmsToken: (0, settings_1.mask)(s.cmsToken) },
            fromEnv: {
                webhookSecret: (0, settings_1.fromEnv)('webhookSecret'),
                cmsToken: (0, settings_1.fromEnv)('cmsToken'),
                apiBase: (0, settings_1.fromEnv)('apiBase'),
                siteUrl: (0, settings_1.fromEnv)('siteUrl'),
                adminUrl: (0, settings_1.fromEnv)('adminUrl'),
                mediaBaseUrl: (0, settings_1.fromEnv)('mediaBaseUrl'),
            },
            webhookUrl: `${s.adminUrl}${prefix}/tribunedesk/webhook`,
            contentTypes: Object.values(strapi.contentTypes)
                .filter((ct) => ct.uid.startsWith('api::') && ct.kind === 'collectionType')
                .map((ct) => { var _a; return ({ uid: ct.uid, name: ((_a = ct.info) === null || _a === void 0 ? void 0 : _a.displayName) || ct.uid, attributes: Object.keys(ct.attributes) }); }),
            imageHosts: (await (0, settings_1.getState)('image-hosts', { hosts: [] })).hosts || [],
            people: await strapi.db.query(models_1.UID.person).findMany({ orderBy: { last_seen: 'desc' }, limit: 100 }),
        };
    },
    async putSettings(ctx) {
        const input = pick(ctx.request.body);
        if (input.apiBase) {
            const problem = (0, api_1.checkApiBase)(input.apiBase);
            if (problem)
                return ctx.badRequest(problem);
        }
        if (input.contentType && !strapi.contentType(input.contentType))
            return ctx.badRequest('Unknown content type.');
        const before = await (0, settings_1.getSettings)();
        await (0, settings_1.saveSettings)(input);
        (0, hooks_1.forgetTargets)();
        const after = await (0, settings_1.getSettings)();
        // A new token: read the image hosts and send the categories at once
        // (guide/complete-integration.md, Background jobs).
        if (after.cmsToken && after.cmsToken !== before.cmsToken) {
            await (0, images_1.refreshImageHosts)(true).catch(() => undefined);
            await (0, jobs_1.enqueue)('taxonomy-full', {}, { uniqueKey: 'taxonomy-full' });
        }
        ctx.body = { ok: true };
    },
    async log(ctx) {
        ctx.body = { delivery: await (0, log_1.recent)('delivery'), media: await (0, log_1.recent)('media') };
    },
    async action(ctx) {
        const name = ctx.params.name;
        const body = ctx.request.body || {};
        if (name === 'backfill')
            ctx.body = { message: await (0, linkback_1.backfill)() };
        else if (name === 'taxonomy')
            ctx.body = await (0, taxonomy_1.fullRun)();
        else if (name === 'image-hosts')
            ctx.body = { hosts: await (0, images_1.refreshImageHosts)(true) };
        else if (name === 'held')
            ctx.body = await media.listHeld();
        else if (name === 'decide')
            ctx.body = await media.decideHeld(body.held_id, body.decision);
        else if (name === 'resync')
            ctx.body = await media.resyncState();
        else if (name === 'resync-start')
            ctx.body = await media.startResync(body.direction);
        else if (name === 'resync-confirm')
            ctx.body = await media.confirmResync();
        else
            return ctx.notFound();
    },
};
