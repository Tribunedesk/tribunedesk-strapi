'use strict';

const site = require('./site');

// Demo data only: the authors, categories and tags a newsroom would already have, so the
// plugin has terms to match and a default author. A real site has its own.

const AUTHORS = [
  { name: 'Redakcja', email: 'redakcja@example.com' },
  { name: 'Anna Editor', email: 'anna@example.com' },
];
const CATEGORIES = ['Local politics', 'Sport', 'Culture'];
const TAGS = ['City budget', 'Transport', 'Weather'];

async function seed(strapi) {
  const authors = strapi.documents('api::author.author');
  if ((await authors.count({})) > 0) return;
  let first = null;
  for (const a of AUTHORS) {
    const doc = await authors.create({ data: a });
    first = first || doc;
  }
  for (const name of CATEGORIES) await strapi.documents('api::category.category').create({ data: { name, slug: slugify(name) } });
  for (const name of TAGS) await strapi.documents('api::tag.tag').create({ data: { name, slug: slugify(name) } });

  const store = strapi.store({ type: 'plugin', name: 'tribunedesk' });
  const settings = (await store.get({ key: 'settings' })) || {};
  // The demo turns the media library sync on from the start (level 4) and uses its own
  // public pages for permalinks.
  await store.set({
    key: 'settings',
    value: {
      mediaEnabled: true,
      permalinkPattern: '{siteUrl}/artykul/{slug}',
      ...settings,
      defaultAuthor: settings.defaultAuthor || first.documentId,
    },
  });
  strapi.log.info('[demo] seeded authors, categories and tags');
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

module.exports = {
  register({ strapi }) {
    // Behind Cloudflare (Flexible TLS) the ingress tells Strapi the request was http;
    // Cloudflare's own CF-Visitor header keeps the real scheme, so the admin's secure
    // cookies work. Only with IS_PROXIED (the sandbox).
    if (process.env.IS_PROXIED === 'true') {
      strapi.server.use(async (ctx, next) => {
        const visitor = ctx.get('cf-visitor');
        if (visitor.includes('"https"')) ctx.request.headers['x-forwarded-proto'] = 'https';
        await next();
      });
    }
  },
  async bootstrap({ strapi }) {
    await seed(strapi);
    site.register(strapi);
  },
};
