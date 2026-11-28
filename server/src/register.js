"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const models_1 = require("./models");
const hooks_1 = require("./services/hooks");
const media_1 = require("./services/media");
const MAX_BODY = 2 * 1024 * 1024;
function readRaw(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(Object.assign(new Error('too large'), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}
const register = ({ strapi }) => {
    for (const model of models_1.models)
        strapi.get('models').add(model);
    // Strapi parses every JSON body (`strapi::body`) before a plugin route runs, and the
    // signature is checked on the raw bytes (guide/1-article-delivery.md, "Verifying the
    // signature", step 1). Application middlewares are mounted at bootstrap, so this one,
    // added at register, runs before the body parser: it keeps the raw bytes of the webhook
    // only, and marks the body as binary so the parser leaves it alone.
    const prefix = strapi.config.get('api.rest.prefix', '/api').replace(/\/+$/, '');
    const webhookPath = `${prefix}/tribunedesk/webhook`;
    strapi.server.use(async (ctx, next) => {
        if (ctx.method === 'POST' && (ctx.path === webhookPath || ctx.path === `${webhookPath}/`)) {
            try {
                ctx.state.tribunedeskRawBody = await readRaw(ctx.req);
            }
            catch (error) {
                ctx.status = error.status || 400;
                ctx.body = { error: 'unreadable body' };
                return;
            }
            ctx.request.headers['content-type'] = 'application/octet-stream';
        }
        await next();
    });
    (0, hooks_1.registerDocumentHooks)(strapi);
    (0, media_1.registerMediaHooks)(strapi);
};
exports.default = register;
