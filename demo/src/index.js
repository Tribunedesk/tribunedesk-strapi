'use strict';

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
  // The demo turns the media library sync on from the start (level 4).
  await store.set({ key: 'settings', value: { mediaEnabled: true, ...settings, defaultAuthor: settings.defaultAuthor || first.documentId } });
  strapi.log.info('[demo] seeded authors, categories and tags');
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

module.exports = {
  register() {},
  async bootstrap({ strapi }) {
    await seed(strapi);
  },
};
