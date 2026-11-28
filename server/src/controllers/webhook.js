"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const delivery_1 = require("../services/delivery");
const settings_1 = require("../services/settings");
const posts_1 = require("../services/posts");
const content_1 = require("../services/content");
exports.default = {
    // POST /api/tribunedesk/webhook: the article delivery webhook (guide/1-article-delivery.md).
    async receive(ctx) {
        const raw = ctx.state.tribunedeskRawBody;
        if (!raw) {
            ctx.status = 400;
            ctx.body = { error: 'no body' };
            return;
        }
        const h = ctx.request.headers;
        const answer = await (0, delivery_1.receive)(raw, {
            'webhook-id': h['webhook-id'],
            'webhook-timestamp': h['webhook-timestamp'],
            'webhook-signature': h['webhook-signature'],
            'x-delivery-id': h['x-delivery-id'],
        });
        ctx.status = answer.status;
        ctx.type = 'application/json';
        ctx.body = answer.body;
    },
    // GET /api/tribunedesk/read-more/:documentId: the "read more" box of a public post, for
    // the site's frontend (guide/3-full-content.md, The "read more" box).
    async readMore(ctx) {
        const s = await (0, settings_1.getSettings)();
        const t = (0, posts_1.target)(s);
        const rec = await (0, content_1.articles)().findOne({ where: { document_id: ctx.params.documentId } });
        const data = [];
        if (rec) {
            for (const id of await (0, content_1.readMoreOf)(s, t, rec.article_id)) {
                const other = await (0, content_1.articles)().findOne({ where: { article_id: id } });
                const pub = other && (await (0, posts_1.getPublished)(t, other.document_id));
                if (pub)
                    data.push({ documentId: pub.documentId, title: (0, posts_1.getPath)(pub, t.fields.title), url: (0, posts_1.permalinkOf)(s, t, pub) });
            }
        }
        ctx.body = { data };
    },
};
