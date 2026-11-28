'use strict';

// A tiny public site for the demo, served by Strapi itself: the list of published articles
// and one page per article. A real Strapi site has its own frontend; this one shows what the
// frontend does with the plugin's data: the article, the AI label as JSON-LD in <head>
// (guide/3-full-content.md, "The AI label") and the "read more" box.

const UID = 'api::article.article';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// JSON inside <script>: `<` escaped, so no value can close the element.
const jsonLd = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

const page = ({ title, head = '', body }) => `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>
  body{font:17px/1.6 Georgia,serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
  header a{font:600 14px system-ui,sans-serif;color:#555;text-decoration:none}
  h1{font:700 2rem/1.25 system-ui,sans-serif;margin:.5rem 0 1rem}
  .lead{font-size:1.15rem;color:#333}
  .meta{font:13px system-ui,sans-serif;color:#666}
  img{max-width:100%;height:auto}
  figure{margin:1.5rem 0} figcaption{font:13px system-ui,sans-serif;color:#666}
  .alignleft{float:left;margin-right:1rem;max-width:45%} .alignright{float:right;margin-left:1rem;max-width:45%}
  aside{border-top:2px solid #1d1d1f;margin-top:2rem;padding-top:.5rem;font-family:system-ui,sans-serif}
  .banner{font:13px system-ui,sans-serif;background:#fff6d6;padding:.5rem .75rem;border-radius:6px}
  li{margin:.4rem 0}
</style>${head}</head>
<body><header><a href="/artykuly">Tribune Desk × Strapi — demo</a></header>
<p class="banner">Serwis demonstracyjny: treści testowe, strona nie jest indeksowana.</p>
${body}</body></html>`;

function register(strapi) {
  async function list(ctx) {
    const articles = await strapi.documents(UID).findMany({
      status: 'published',
      sort: 'publishedAt:desc',
      limit: 50,
      fields: ['title', 'slug', 'lead', 'publishedAt'],
    });
    const items = articles
      .map((a) => `<li><a href="/artykul/${encodeURIComponent(a.slug)}">${esc(a.title)}</a>
        <div class="meta">${esc(new Date(a.publishedAt).toLocaleString('pl-PL'))}</div></li>`)
      .join('');
    ctx.type = 'text/html';
    ctx.body = page({
      title: 'Tribune Desk × Strapi — demo',
      body: `<h1>Opublikowane artykuły</h1><ul>${items || '<li>Jeszcze nic. Wyślij artykuł z Tribune Desk i opublikuj go w Strapi.</li>'}</ul>`,
    });
  }

  async function article(ctx) {
    const doc = await strapi.documents(UID).findFirst({
      status: 'published',
      filters: { slug: ctx.params.slug },
      populate: { cover: true, author: true, category: true, tags: true, seo: true },
    });
    if (!doc) {
      ctx.status = 404;
      ctx.type = 'text/html';
      ctx.body = page({ title: 'Nie ma takiego artykułu', body: '<h1>Nie ma takiego artykułu</h1>' });
      return;
    }
    const label = doc.aiProvenance;
    const head = [
      doc.seo?.metaDescription ? `<meta name="description" content="${esc(doc.seo.metaDescription)}">` : '',
      label?.jws
        ? `<script type="application/ld+json">${jsonLd({
            '@context': 'https://schema.org',
            '@type': 'NewsArticle',
            identifier: label.claims?.article_id,
            dateCreated: label.claims?.generated_at,
            digitalSourceType: label.claims?.digital_source_type,
            hfProvenanceJws: label.jws,
          })}</script>`
        : '',
    ].join('');

    let readMore = [];
    try {
      const rec = await strapi.db.query('tribunedesk::article').findOne({ where: { document_id: doc.documentId } });
      if (rec) {
        const rows = await strapi.db.query('tribunedesk::read-more').findMany({ where: { source_article_id: rec.article_id } });
        for (const row of rows) {
          const other = await strapi.db.query('tribunedesk::article').findOne({ where: { article_id: row.target_article_id } });
          const pub = other && (await strapi.documents(UID).findOne({ documentId: other.document_id, status: 'published', fields: ['title', 'slug'] }));
          if (pub) readMore.push(pub);
        }
      }
    } catch {
      readMore = [];
    }

    const cover = doc.cover?.url ? `<figure><img src="${esc(doc.cover.url)}" alt="${esc(doc.cover.alternativeText || '')}">${doc.cover.caption ? `<figcaption>${esc(doc.cover.caption)}</figcaption>` : ''}</figure>` : '';
    const terms = [doc.category?.name, ...(doc.tags || []).map((t) => t.name)].filter(Boolean).map(esc).join(' · ');
    ctx.type = 'text/html';
    ctx.body = page({
      title: doc.seo?.metaTitle || doc.title,
      head,
      body: `<article>
        <div class="meta">${terms}</div>
        <h1>${esc(doc.title)}</h1>
        <div class="meta">${esc(doc.author?.name || '')} · ${esc(new Date(doc.publishedAt).toLocaleString('pl-PL'))}${label?.jws ? ' · tekst przygotowany z pomocą AI' : ''}</div>
        ${doc.lead ? `<p class="lead">${esc(doc.lead)}</p>` : ''}
        ${cover}
        ${doc.content || ''}
      </article>
      ${readMore.length ? `<aside><strong>Czytaj więcej</strong><ul>${readMore.map((r) => `<li><a href="/artykul/${encodeURIComponent(r.slug)}">${esc(r.title)}</a></li>`).join('')}</ul></aside>` : ''}`,
    });
  }

  strapi.server.routes([
    { method: 'GET', path: '/artykuly', handler: list, config: { auth: false } },
    { method: 'GET', path: '/artykul/:slug', handler: article, config: { auth: false } },
  ]);
}

module.exports = { register };
