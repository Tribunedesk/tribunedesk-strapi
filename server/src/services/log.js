"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.log = log;
exports.recent = recent;
const strapi_1 = require("../strapi");
const models_1 = require("../models");
// A short log of what the integration did, shown on the settings screen. Media events are
// kept apart so they do not push the deliveries out (guide/complete-integration.md,
// "Settings and operation"). Never log a secret or a token.
const KEEP = 60;
async function log(channel, message, opts = {}) {
    const level = opts.level || 'info';
    try {
        const q = (0, strapi_1.st)().db.query(models_1.UID.log);
        await q.create({
            data: {
                channel,
                level,
                article_id: opts.articleId || null,
                message: message.slice(0, 2000),
                created_at: new Date(),
            },
        });
        const old = await q.findMany({
            where: { channel },
            orderBy: { id: 'desc' },
            offset: KEEP,
            limit: 500,
            select: ['id'],
        });
        if (old.length)
            await q.deleteMany({ where: { id: { $in: old.map((r) => r.id) } } });
    }
    catch (error) {
        (0, strapi_1.st)().log.warn(`[tribunedesk] could not write the log: ${error.message}`);
    }
    const line = `[tribunedesk] ${opts.articleId ? `${opts.articleId}: ` : ''}${message}`;
    if (level === 'error')
        (0, strapi_1.st)().log.error(line);
    else if (level === 'warn')
        (0, strapi_1.st)().log.warn(line);
    else
        (0, strapi_1.st)().log.debug(line);
}
async function recent(channel, limit = 40) {
    return (0, strapi_1.st)().db.query(models_1.UID.log).findMany({ where: { channel }, orderBy: { id: 'desc' }, limit });
}
