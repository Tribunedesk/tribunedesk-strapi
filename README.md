# Tribune Desk for Strapi 5

[Polski](README.pl.md)

`strapi-plugin-tribunedesk` connects a Strapi 5 site with [Tribune Desk](https://tribunedesk.com), the
newsroom tool that writes articles. It implements the open
[Tribune Desk CMS API](https://github.com/Tribunedesk/tribunedesk-cms-api) at contract **3.9.0-draft**,
levels 1 to 4, the same scope as the Tribune Desk plugin for WordPress:

| Level | What the site gets |
|---|---|
| 1. Article delivery | "Send to CMS" in Tribune Desk makes a draft, a scheduled post or a published post in Strapi, signed and checked (Standard Webhooks). |
| 2. Link back | Tribune Desk learns the public address of every published post, with retries. |
| 3. Full content | Internal links, the "read more" box, SEO fields, author, language, the AI label, categories and tags. |
| 4. Media library | Strapi's media library and Tribune Desk's photo library stay in sync both ways. |

Every level passes `tdkit check` of the [Tribune Desk CMS kit](https://github.com/Tribunedesk/tribunedesk-cms-kit)
(v1.8.2) against a local mock of Tribune Desk; CI runs it on every change.

## Requirements

- Strapi 5 (tested on 5.64.0), Node.js 20 or newer, PostgreSQL, MySQL or SQLite.
- A collection type for articles with **Draft & Publish** on.
- From Tribune Desk (ask your contact): a signing secret (`whsec_…`) and your webhook address set for
  your organization; a token (`tdcms_…`) with `articles:read` and `articles:write`; for the media
  library also `media:read`, `media:write`, `settings:read` (and `backfill:write` for the historical
  import). You can install and test everything before you have them.

## Install

```bash
npm install strapi-plugin-tribunedesk
npm run build      # rebuilds the admin panel with the plugin's settings screen
npm run start
```

Strapi enables an installed plugin by itself. The plugin adds its own tables
(`tribunedesk_*`) on the first start. Strapi drops the tables of a plugin that is no longer
loaded at the next start, so removing the plugin removes its state (which article is which post,
the media pairs, the queues); keep a database backup before you uninstall it.

## Configure

1. Put the secret and the token into the environment of the Strapi server (they win over the
   settings screen and never show there in full):

   ```bash
   TD_WEBHOOK_SECRET=whsec_...         # two values separated by a space during a rotation
   TD_CMS_TOKEN=tdcms_...
   TD_SITE_URL=https://www.example.com # the public address of your frontend
   TD_ADMIN_URL=https://cms.example.com
   # TD_API_BASE=https://api.tribunedesk.com   (default)
   # TD_MEDIA_BASE_URL=https://cms.example.com (when upload URLs are relative)
   ```

2. Open **Settings → Tribune Desk → Integration** in the Strapi admin:
   - copy the **webhook address** (`https://<your-strapi>/api/tribunedesk/webhook`) to your Tribune
     Desk contact or to Tribune Desk Settings → Integrations;
   - pick the **content type** and map its attributes: title, slug, excerpt, body, featured image,
     author, categories, tags, SEO fields (`component.field` reaches into a single component, e.g.
     `seo.metaTitle`), the AI label (a JSON attribute) and "keep off Facebook" (a boolean). A name
     the content type does not have is ignored, so your own schema is a matter of configuration;
   - set the **permalink pattern** (`{siteUrl}/{slug}`, also `{documentId}` and `{id}`), the default
     author and, once people have sent articles, the mapping of Tribune Desk people to your authors;
   - choose **Publish immediately** (a new post without a mode from Tribune Desk) and **Tribune Desk
     may not publish** (publish and schedule from Tribune Desk count as no mode; off by default);
   - turn on the **media library** sync if you want level 4, and map alt text and caption.

3. Keep the server clock in sync (NTP): a clock more than 5 minutes off makes the signature check
   fail and articles are lost (`guide/1-article-delivery.md`, "Your answer").

## What runs in the background

The plugin registers one Strapi cron task, every minute, in the server process. It runs the jobs
of `guide/complete-integration.md`, "Background jobs": image retries, link back retries (5 min up
to 15 h), scheduled publishing, the hourly read of `image_hosts`, the daily category run and the
media sync (pull every 5 minutes, own edits every minute). Every job takes a lock in the database,
so several Strapi instances can run side by side. Strapi Community has no scheduling of drafts, so
the plugin publishes scheduled posts itself, through the Document Service; publishing hooks of your
own see it like an editor's publish.

## Your frontend

Strapi is headless, so two things of level 3 are your frontend's:

- **The AI label.** Print the mapped JSON attribute (`claims` and `jws`) in the `<head>` of the
  article page as JSON-LD (`guide/3-full-content.md`, "The AI label"); encode it yourself, e.g.
  `JSON.stringify` with `<` escaped:

  ```html
  <script type="application/ld+json">
  {"@context":"https://schema.org","@type":"NewsArticle","identifier":"<claims.article_id>",
   "dateCreated":"<claims.generated_at>","digitalSourceType":"<claims.digital_source_type>",
   "hfProvenanceJws":"<jws>"}
  </script>
  ```

- **The "read more" box.** `GET /api/tribunedesk/read-more/:documentId` answers the public posts
  that belong in the box of a post: `{"data":[{"documentId","title","url"}]}`.

The body is stored as filtered HTML in the mapped attribute (a rich text or text attribute);
render it as HTML.

## Developer commands

`tdkit check` drives the integration through commands. Run them from the Strapi project:

```bash
npx tribunedesk inspect <article_id>       # the post made from an article, as JSON
npx tribunedesk publish <article_id>       # publish it as an editor would, and send the link back
npx tribunedesk taxonomy-sync              # one full run of categories and tags
npx tribunedesk sync                       # one media library cycle
npx tribunedesk media-inspect <id> | media-add <file> | media-edit <id> <field> <value> | media-delete <id> | reset
npx tribunedesk jobs                       # run due background jobs once
```

They boot Strapi without its HTTP server (5 to 10 s each). Testing:

```bash
uvx --from git+https://github.com/Tribunedesk/tribunedesk-cms-kit@v1.8.2 tdkit docs
scripts/demo-server.sh &      # the demo app in demo/, with the mock's CA in TD_CA_BUNDLE
TD_DOCS=<path from tdkit docs> scripts/check.sh 1,2,3,4
```

## The demo's content model, and why

`demo/` holds the most standard news model we could find for Strapi 5, so the plugin is shown
without assumptions about one publisher's schema:

- `article` (Draft & Publish): `title`, `slug` (uid), `lead`, `content` (rich text), `cover`
  (one image), `author` (an `author` collection), `category` (one), `tags` (many), `seo` (the
  `shared.seo` component), `noFacebook` (boolean), `aiProvenance` (JSON).
- **SEO as a component, not a plugin.** Strapi 5 has no official SEO plugin; its own example
  templates (blog, corporate) model SEO as a `shared.seo` component with `metaTitle` and
  `metaDescription`, which is what the field mapping points to (`seo.metaTitle`).
- **i18n off.** Internationalization is part of Strapi 5's core, but turning it on is a decision
  of each site. The demo article is not localized; the plugin handles a localized one (the
  delivery's `language` becomes the locale when the site has it). Revisit when a client's schema
  is localized.

Another schema is a matter of the field mapping on the settings screen.

## Strapi 4

The plugin targets Strapi 5. A Strapi 4 version keeps the protocol code (`server/src/lib`, the
delivery steps, the jobs, the media sync) and changes the Strapi glue:

| Here (Strapi 5) | In Strapi 4 |
|---|---|
| Document Service (`strapi.documents(uid)`), `documentId`, draft and published rows | Entity Service (`strapi.entityService`), numeric `id`, one row with `publishedAt` (publish = set `publishedAt`, a draft = `null`) |
| Publish hook: `strapi.documents.use()` middleware on `publish` | Lifecycle `afterUpdate` / `afterCreate` on the article model, comparing `publishedAt` before and after |
| A published post filled on both rows (`fillPublic`) | An ordinary update of the one row |
| `strapi.cron.add()` (always running) | `strapi.cron.add()` exists; check on the client's version whether its tasks need `cron.enabled: true` in `config/server.js` (Strapi 4 defaults it to `false`) |
| Raw models with unique indexes (`strapi.get('models').add`) | Not available to plugins; a plugin content type plus a unique index from a migration in `database/migrations` |
| Raw body: `strapi.server.use()` in `register()` runs before `strapi::body` | The same (Strapi 4 also mounts app middlewares at bootstrap); check `strapi.server.use` order on the client's version |
| Admin: `@strapi/strapi/admin` (`useFetchClient`, `Layouts`, `Page`), Design System v2 | `@strapi/helper-plugin` (`useFetchClient`, `request`), Design System v1 components |
| Plugin build: `@strapi/sdk-plugin` | `@strapi/pack-up` or the Strapi 4 plugin generator |
| i18n locale on create: `locale` parameter of the Document Service | `locale` in the entity data; localizations as separate entries |
| Upload: `plugin::upload.file`, `upload.updateFileInfo` | Same names |

## Limitations

- Webhook mode only: read mode (a site without a public address) is not built.
- The body attribute must hold HTML (rich text or text); Strapi's `blocks` attribute is not
  supported yet.
- Strapi's media library has no description field: `description` from Tribune Desk is not stored.
- Files sent in a historical import are not paired back until Tribune Desk imports them; their
  later edits are sent once a pair is known.
- A localized content type gets the delivery's `language` as its locale when the locale exists;
  otherwise the default locale (and a line in the log).

## Security

- Every delivery is checked on the raw bytes before parsing (HMAC-SHA256, constant-time compare,
  5 minutes). Without a secret every delivery answers 401.
- The body passes `sanitize-html` with the allow list of `guide/complete-integration.md`; embeds
  are kept only from YouTube, Vimeo, X, Instagram, TikTok and Facebook players, checked on the
  parsed address.
- Images are downloaded only from the hosts Tribune Desk lists (`image_hosts`), over https.
- The token is sent only to an https API address, never with redirects.

## License

MIT, see [LICENSE](LICENSE).
