import { st } from '../strapi';
import { UID } from '../models';
import { sanitizeArticleHtml } from '../lib/sanitize';
import { UUID } from '../lib/publication';
import { fillPublic, getDraft, getPath, getPublished, permalinkOf, updateDraft, type Target } from './posts';
import type { Settings } from './settings';
import { log } from './log';

// Internal links (guide/3-full-content.md, "Internal links"; guide/complete-integration.md,
// "When a post becomes public"). The post keeps the filtered body with its placeholders
// (`source_html`); what an editor sees is that body with every placeholder whose target is
// public replaced by the target's address, and every other placeholder reduced to its text.

export const articles = () => st().db.query(UID.article);

export function placeholderIds(html: string, prefix: string | null | undefined): string[] {
  if (!prefix) return [];
  const ids = new Set<string>();
  const re = /href\s*=\s*"([^"]*)"/gi;
  for (const m of html.matchAll(re)) {
    const href = m[1].replace(/&amp;/g, '&');
    if (!href.startsWith(prefix)) continue;
    const id = href.slice(prefix.length).split(/[/?#]/)[0].toLowerCase();
    if (UUID.test(id)) ids.add(id);
  }
  return [...ids];
}

// The public address of the post made from each article, or null.
export async function addressesOf(s: Settings, t: Target, ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const id of ids) {
    const rec = await articles().findOne({ where: { article_id: id } });
    const pub = rec?.document_id ? await getPublished(t, rec.document_id) : null;
    out.set(id, pub ? permalinkOf(s, t, pub) : null);
  }
  return out;
}

export function render(source: string, prefix: string | null | undefined, addresses: Map<string, string | null>): string {
  if (!prefix) return source;
  return sanitizeArticleHtml(source, {
    rewriteLink: (href) => {
      if (!href.startsWith(prefix)) return undefined;
      const id = href.slice(prefix.length).split(/[/?#]/)[0].toLowerCase();
      return addresses.get(id) ?? null;
    },
  });
}

export async function renderFor(s: Settings, t: Target, rec: any, source = rec.source_html): Promise<string> {
  const prefix = rec.state?.link_prefix;
  const ids = placeholderIds(source || '', prefix);
  return render(source || '', prefix, await addressesOf(s, t, ids));
}

// Re-renders the body of one post, unless an editor changed it since we wrote it.
async function rerender(s: Settings, t: Target, rec: any): Promise<boolean> {
  const body = t.fields.body;
  if (!body || !rec.source_html) return false;
  const html = await renderFor(s, t, rec);
  if (html === rec.rendered_html) return false;
  const draft = await getDraft(t, rec.document_id);
  if (!draft) return false;
  const published = await getPublished(t, rec.document_id);
  if (published) {
    if (getPath(published, body) !== rec.rendered_html) return false;
    await fillPublic(t, rec.document_id, { [body]: html });
  } else {
    if (getPath(draft, body) !== rec.rendered_html) return false;
    await updateDraft(t, rec.document_id, { [body]: html });
  }
  await articles().update({ where: { id: rec.id }, data: { rendered_html: html } });
  return true;
}

// Before a post is published: its own placeholders whose targets are public get their
// addresses in the draft, so the published copy carries them.
export async function resolveOwnLinks(s: Settings, t: Target, documentId: string) {
  const rec = await articles().findOne({ where: { document_id: documentId } });
  if (!rec?.source_html || !t.fields.body) return;
  const draft = await getDraft(t, documentId);
  if (!draft || getPath(draft, t.fields.body) !== rec.rendered_html) return;
  const html = await renderFor(s, t, rec);
  if (html !== rec.rendered_html) {
    await updateDraft(t, documentId, { [t.fields.body]: html });
    await articles().update({ where: { id: rec.id }, data: { rendered_html: html } });
  }
}

// After a post became public: earlier posts that link to it get its address. Bounded like
// the WordPress plugin (50 posts); the rest are repaired when they are delivered again.
export async function repairEarlierPosts(s: Settings, t: Target, articleId: string) {
  const rows = await articles().findMany({
    where: { link_targets: { $contains: articleId }, article_id: { $ne: articleId } },
    limit: 51,
  });
  if (rows.length > 50) {
    await log('delivery', 'More than 50 posts link to this article; the first 50 were repaired.', { articleId, level: 'warn' });
  }
  for (const rec of rows.slice(0, 50)) {
    await rerender(s, t, rec).catch((error) =>
      log('delivery', `Could not repair links: ${(error as Error).message}`, { articleId: rec.article_id, level: 'warn' })
    );
  }
}

// The "read more" box (guide/3-full-content.md): the articles whose `backlink_sources`
// name this one, shown on this post when they are public.
export async function readMoreOf(s: Settings, t: Target, articleId: string): Promise<string[]> {
  const rows = await st().db.query(UID.readMore).findMany({
    where: { source_article_id: articleId },
    orderBy: [{ distance: 'asc' }, { id: 'asc' }],
  });
  const out: string[] = [];
  for (const row of rows) {
    if (row.target_article_id === articleId || out.includes(row.target_article_id)) continue;
    const rec = await articles().findOne({ where: { article_id: row.target_article_id } });
    if (rec?.document_id && (await getPublished(t, rec.document_id))) out.push(row.target_article_id);
  }
  return out;
}

export async function storeBacklinkSources(articleId: string, sources: unknown) {
  // A missing key or null leaves the links alone; a list replaces the previous one.
  if (!Array.isArray(sources)) return;
  const q = st().db.query(UID.readMore);
  await q.deleteMany({ where: { target_article_id: articleId } });
  for (const src of sources) {
    const id = typeof src?.article_id === 'string' ? src.article_id.toLowerCase() : null;
    if (!id || id === articleId) continue;
    await q.create({
      data: { source_article_id: id, target_article_id: articleId, distance: typeof src.distance === 'number' ? src.distance : null },
    });
  }
}
