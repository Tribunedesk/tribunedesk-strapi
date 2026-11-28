# Changelog

## 0.1.0

First release. Contract 3.9.0-draft, levels 1-4, webhook mode; `tdkit check` 1.8.2 green on
levels 1, 2, 3 and 4 (Strapi 5.64.0, PostgreSQL).

- Level 1: signed deliveries (Standard Webhooks, raw body kept before Strapi's body parser), one
  post per article under a database lock, older sends ignored, the HTML filter of the guide on
  `sanitize-html`, featured and body images from `image_hosts` only, draft, scheduled or published
  posts (the plugin publishes scheduled posts itself), "Tribune Desk may not publish".
- Level 2: the link back on every publication (editor, bulk, scheduler, API), retried from 5
  minutes to 15 hours, the "keep off Facebook" field, a backfill of older posts.
- Level 3: internal links with placeholders resolved and repaired later, the "read more" box with a
  public route, SEO fields, author by mapping or e-mail, language as locale, the AI label,
  categories and tags (full daily run and single changes).
- Level 4: the media library sync both ways with versions and conflicts, held batches and the
  resync preview decided on the settings screen, deletions and trash marks, the historical import.
- Settings screen with field mapping, the deliveries log and the tools of the WordPress plugin.
