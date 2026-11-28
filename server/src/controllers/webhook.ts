import { receive } from '../services/delivery';
import { getSettings } from '../services/settings';
import { target, permalinkOf, getPublished, getPath } from '../services/posts';
import { articles, readMoreOf } from '../services/content';

export default {
  // POST /api/tribunedesk/webhook: the article delivery webhook (guide/1-article-delivery.md).
  async receive(ctx: any) {
    const raw: Buffer | undefined = ctx.state.tribunedeskRawBody;
    if (!raw) {
      ctx.status = 400;
      ctx.body = { error: 'no body' };
      return;
    }
    const h = ctx.request.headers;
    const answer = await receive(raw, {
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
  async readMore(ctx: any) {
    const s = await getSettings();
    const t = target(s);
    const rec = await articles().findOne({ where: { document_id: ctx.params.documentId } });
    const data: { documentId: string; title: string; url: string | null }[] = [];
    if (rec) {
      for (const id of await readMoreOf(s, t, rec.article_id)) {
        const other = await articles().findOne({ where: { article_id: id } });
        const pub = other && (await getPublished(t, other.document_id));
        if (pub) data.push({ documentId: pub.documentId, title: getPath(pub, t.fields.title), url: permalinkOf(s, t, pub) });
      }
    }
    ctx.body = { data };
  },
};
