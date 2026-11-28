import { st, internal } from '../strapi';
import { verifySignature } from '../lib/signature';
import { sanitizeArticleHtml, imagesOf, plainText } from '../lib/sanitize';
import { requestedMode, answerOf, isOlder, type PostState } from '../lib/publication';
import { getSettings, secretsOf, type Settings } from './settings';
import { withLock } from './lock';
import { log } from './log';
import {
  target, getDraft, getPublished, getPath, setPath, relationValue, uniqueSlug, create,
  updateDraft, publish, fillPublic, permalinkOf, editUrlOf, type Target,
} from './posts';
import { articles, placeholderIds, renderFor, storeBacklinkSources } from './content';
import { chooseAuthor, remember } from './authors';
import { termsForDelivery, termsOnPost } from './taxonomy';
import { absoluteFileUrl, download, findExisting, imageHosts, recordAsset, type DeliveryImage } from './images';
import { enqueue, registerJob } from './jobs';
import { afterPublished, socialFlagOf } from './linkback';

// One delivery, step by step (guide/complete-integration.md, "One delivery, step by step").

// Budgets that keep the answer within Tribune Desk's 30 seconds (guide/1-article-delivery.md,
// "Your answer"): the wait for another attempt of the same article, then the images.
const LOCK_WAIT_MS = 8000;
const FEATURED_MS = 10_000;
const BODY_MS = 8000;

export type DeliveryAnswer = { status: number; body: Record<string, unknown> };

export async function receive(raw: Buffer, headers: Record<string, string | undefined>): Promise<DeliveryAnswer> {
  const s = await getSettings();
  const secrets = secretsOf(s);
  if (!secrets.length) {
    await log('delivery', 'Delivery refused: no signing secret is set (TD_WEBHOOK_SECRET or the settings).', { level: 'error' });
    return { status: 401, body: { error: 'signature' } };
  }
  const ok = verifySignature(secrets, {
    id: headers['webhook-id'],
    timestamp: headers['webhook-timestamp'],
    signature: headers['webhook-signature'],
  }, raw);
  if (!ok) {
    await log('delivery', 'Delivery refused: the signature does not verify or the clock is more than 5 minutes off.', { level: 'warn' });
    return { status: 401, body: { error: 'signature' } };
  }

  let body: any;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'invalid JSON' } };
  }
  if (!body || typeof body.article_id !== 'string' || !body.article_id || typeof body.html !== 'string') {
    return { status: 400, body: { error: 'article_id and html are required' } };
  }
  const articleId = body.article_id.toLowerCase();
  const deliveryId = headers['x-delivery-id'] || headers['webhook-id'] || null;

  try {
    const result = await withLock(`article:${articleId}`, LOCK_WAIT_MS, 60_000, () =>
      internal.run({ reason: 'delivery' }, () => apply(s, body, articleId, deliveryId))
    );
    if (!result.ok) {
      await log('delivery', 'Another attempt of this article is being written; Tribune Desk tries again.', { articleId, level: 'warn' });
      return { status: 503, body: { error: 'busy' } };
    }
    return { status: 200, body: result.value };
  } catch (error) {
    await log('delivery', `Delivery failed: ${(error as Error).message}`, { articleId, level: 'error' });
    st().log.error(error);
    return { status: 500, body: { error: 'internal error' } };
  }
}

type Rec = any;

async function stateOf(t: Target, rec: Rec, documentId: string): Promise<PostState> {
  const pub = await getPublished(t, documentId);
  if (pub) return { status: 'published', at: new Date(pub.publishedAt) };
  if (rec?.scheduled_at) return { status: 'scheduled', at: new Date(rec.scheduled_at) };
  return { status: 'draft' };
}

async function answerFor(s: Settings, t: Target, rec: Rec, documentId: string, status: string, extra: Record<string, unknown> = {}) {
  const state = await stateOf(t, rec, documentId);
  const out: Record<string, unknown> = {
    cms_post_id: documentId,
    status,
    edit_url: editUrlOf(s, t, documentId),
    publication: answerOf(state),
    ...extra,
  };
  if (state.status === 'published') {
    const pub = await getPublished(t, documentId);
    out.permalink = permalinkOf(s, t, pub);
    const social = socialFlagOf(t, pub);
    if (social !== undefined) out.social_queue_exclude = social;
  }
  return out;
}

function mainImage(body: any): DeliveryImage | null {
  const img = body.featured_image || (Array.isArray(body.generated_images) ? body.generated_images[0] : null);
  return img && typeof img.url === 'string' ? img : null;
}

async function apply(s: Settings, body: any, articleId: string, deliveryId: string | null) {
  const t = target(s);
  let rec = await articles().findOne({ where: { article_id: articleId } });
  let draft = rec?.document_id ? await getDraft(t, rec.document_id) : null;

  // An older send that arrives after a newer one changes nothing (guide 1, Order of sends).
  if (rec && draft && isOlder(body.sent_at, rec.sent_at)) {
    return answerFor(s, t, rec, draft.documentId, 'updated');
  }

  const published = draft ? await getPublished(t, draft.documentId) : null;
  const isNew = !draft;
  const isPublic = Boolean(published);
  const prefix = typeof body.link_placeholder_prefix === 'string' && body.link_placeholder_prefix ? body.link_placeholder_prefix : null;
  const hosts = await imageHosts();
  const title = plainText(body.title) || plainText(body.topic) || 'Untitled';
  const data: any = {};
  const images: { file?: any; delivered?: DeliveryImage | null } = {};
  const notes: string[] = [];
  let pendingFeatured: DeliveryImage | null = null;

  // Body: filter, convert library figures, then resolve internal links.
  let source: string | null = null;
  if (!isPublic) {
    const filtered = sanitizeArticleHtml(body.html);
    source = await convertFigures(filtered, hosts, title, notes, articleId);
  }

  // The featured image (complete-integration.md, "What each send changes").
  const img = mainImage(body);
  const currentCover = getPath(draft, t.fields.featuredImage);
  const lastSet = rec?.state?.featured || null;
  let wantImage = false;
  if (img && t.fields.featuredImage) {
    if (isNew) wantImage = true;
    else if (isPublic) wantImage = !getPath(published, t.fields.featuredImage);
    else {
      const differs = !lastSet || (img.asset_id ? lastSet.asset_id !== img.asset_id : lastSet.url !== img.url);
      const editorChose = currentCover && lastSet?.file_id && currentCover.id !== lastSet.file_id;
      const editorChoseWithoutUs = currentCover && !lastSet?.file_id;
      wantImage = (differs && !editorChose && !editorChoseWithoutUs) || (!currentCover && !editorChose);
    }
  }
  if (wantImage && img) {
    const found = await findExisting(img, img.cms_attachment_id ?? img.cms_media_id ?? null);
    if (found) {
      await recordAsset(found.id, img);
      images.file = found;
    } else {
      const got = await download(img, hosts, FEATURED_MS, title);
      if (got.ok) images.file = got.file;
      else {
        notes.push(got.message || "image failed");
        if (got.reason !== 'host') {
          pendingFeatured = img;
          await enqueue('image-retry', { article_id: articleId }, { delaySeconds: 60, uniqueKey: `image-retry:${articleId}` });
        }
      }
    }
    images.delivered = img;
  }

  // SEO fields fill only empty values (complete-integration.md, "SEO and other fields").
  const seo: [keyof Settings['fields'], unknown][] = [
    ['seoTitle', body.seo_title],
    ['metaDescription', body.meta_description],
    ['focusKeyphrase', body.focus_keyphrase],
  ];
  const seoData: any = {};
  const current = published || draft;
  for (const [key, value] of seo) {
    const text = plainText(value);
    if (!text || !t.fields[key]) continue;
    if (isNew || !String(getPath(current, t.fields[key]) ?? '').trim()) setPath(t, seoData, current, key, text);
  }

  let status: string;
  let documentId: string;
  let terms = { data: {} as any, ignored: [] as any[] };

  if (isPublic) {
    // A public post keeps its title, body and author; it gets a late featured image and
    // empty SEO fields (the right column of "What each send changes").
    documentId = draft!.documentId;
    const fill: any = { ...seoData };
    if (images.file && t.fields.featuredImage) fill[t.fields.featuredImage] = images.file.id;
    await fillPublic(t, documentId, fill);
    status = 'skipped_already_published';
  } else {
    setPath(t, data, draft, 'title', title);
    const excerpt = plainText(s.teaserAsExcerpt && body.facebook_teaser ? body.facebook_teaser : body.excerpt);
    if (excerpt && (isNew || !String(getPath(draft, t.fields.excerpt) ?? '').trim())) setPath(t, data, draft, 'excerpt', excerpt);
    Object.assign(data, mergeComponents(data, seoData));
    const author = await chooseAuthor(s, t, body);
    if (author && t.fields.author) data[t.fields.author] = relationValue(t, 'author', [author]);
    if (t.fields.aiProvenance) {
      // An old signature next to new text looks like a forgery: a null label removes it.
      data[t.fields.aiProvenance] = readableLabel(body.ai_provenance);
    }
    terms = await termsForDelivery(s, t, body.taxonomy);
    Object.assign(data, terms.data);
    if (images.file && t.fields.featuredImage) data[t.fields.featuredImage] = images.file.id;

    // Placeholders resolved against the posts that are public now.
    const recLike = { state: { link_prefix: prefix } };
    const rendered = await renderFor(s, t, recLike, source!);
    if (t.fields.body) data[t.fields.body] = rendered;

    if (isNew) {
      const slug = await uniqueSlug(t, title);
      if (slug && t.fields.slug) data[t.fields.slug] = slug;
      const doc = await create(t, data, await localeFor(t, body.language, notes));
      documentId = doc.documentId;
      status = 'created';
    } else {
      documentId = draft!.documentId;
      await updateDraft(t, documentId, data);
      status = 'updated';
    }
    source = source!;
    const row = {
      article_id: articleId,
      document_id: documentId,
      source_html: source,
      rendered_html: rendered,
      link_targets: ` ${placeholderIds(source, prefix).join(' ')} `,
    };
    rec = rec ? await articles().update({ where: { id: rec.id }, data: row }) : await articles().create({ data: { ...row, state: {} } });
  }

  // Store what this send set, the AI label and the links data, then sent_at.
  const state = {
    ...(rec.state || {}),
    link_prefix: isPublic ? rec.state?.link_prefix : prefix,
    internal_links: isPublic ? rec.state?.internal_links : Array.isArray(body.internal_links) ? body.internal_links : [],
    ai_provenance: isPublic ? rec.state?.ai_provenance : readableLabel(body.ai_provenance),
    language: rec.state?.language ?? (typeof body.language === 'string' ? body.language : null),
    featured: images.delivered && images.file
      ? { asset_id: images.delivered.asset_id || null, url: images.delivered.url, file_id: images.file.id }
      : rec.state?.featured || null,
    pending_featured: pendingFeatured || (images.file ? null : rec.state?.pending_featured || null),
  };
  rec = await articles().update({
    where: { id: rec.id },
    data: { state, sent_at: typeof body.sent_at === 'string' ? body.sent_at : rec.sent_at, delivery_id: deliveryId, updated_at: new Date() },
  });
  await storeBacklinkSources(articleId, body.backlink_sources);
  await remember([body.sent_by, body.author]);

  // Publication (guide 1, Publication mode): a public post is never unpublished or moved.
  if (!isPublic) {
    const want = requestedMode(body.publication, s.ignorePublicationMode);
    let mode = want.mode;
    if (mode === 'none') mode = isNew ? (s.publishImmediately ? 'publish' : 'draft') : 'keep' as any;
    if (mode === 'publish') {
      await publish(t, documentId);
      rec = await articles().update({ where: { id: rec.id }, data: { scheduled_at: null } });
      await afterPublished([documentId], { inDelivery: true });
      const pub = await getPublished(t, documentId);
      const url = permalinkOf(s, t, pub);
      const social = socialFlagOf(t, pub);
      rec = await articles().update({ where: { id: rec.id }, data: { reported_url: url, reported_social: social ?? null } });
    } else if (mode === 'schedule' && want.mode === 'schedule') {
      rec = await articles().update({ where: { id: rec.id }, data: { scheduled_at: want.at } });
    } else if (mode === 'draft') {
      rec = await articles().update({ where: { id: rec.id }, data: { scheduled_at: null } });
    }
  }

  if (notes.length) await log('delivery', notes.join('; '), { articleId, level: 'warn' });
  await log('delivery', `Received (${status}).`, { articleId });

  const extra: Record<string, unknown> = {};
  if (images.file && images.delivered) {
    extra.featured_image = {
      asset_id: images.delivered.asset_id || null,
      attachment_id: images.file.id,
      cms_media_id: String(images.file.id),
      url: await absoluteFileUrl(images.file),
    };
  }
  if (body.taxonomy && typeof body.taxonomy === 'object') {
    const after = await getDraft(t, documentId);
    extra.taxonomy = { ...termsOnPost(s, t, after), ignored: terms.ignored };
  }
  return answerFor(s, t, rec, documentId, status, extra);
}

function mergeComponents(data: any, seoData: any) {
  const out: any = {};
  for (const [key, value] of Object.entries(seoData)) {
    out[key] = data[key] && typeof value === 'object' ? { ...data[key], ...(value as any) } : value;
  }
  return out;
}

function readableLabel(label: any) {
  if (!label || typeof label !== 'object' || typeof label.jws !== 'string' || !label.claims) return null;
  return { claims: label.claims, jws: label.jws };
}

// `language` is set only on a new post; a language the CMS does not have leaves the default.
async function localeFor(t: Target, language: unknown, notes: string[]): Promise<string | undefined> {
  if (!t.localized || typeof language !== 'string') return undefined;
  const locales = (await st().plugin('i18n')?.service('locales')?.find()) || [];
  const match = locales.find((l: any) => String(l.code).toLowerCase() === language.toLowerCase());
  if (match) return match.code;
  notes.push(`language ${language} is not a locale of this site; the default locale is used`);
  return undefined;
}

// Library figures become the site's own images (complete-integration.md, "Images in
// detail", Body figures): a figure whose file we have keeps no download; one we do not
// have is downloaded only from image_hosts, within the body budget.
async function convertFigures(html: string, hosts: string[], title: string, notes: string[], articleId: string) {
  const imgs = imagesOf(html).filter((a) => a['data-td-asset-id'] || a['data-td-cms-media-id']);
  if (!imgs.length) return html;
  const deadline = Date.now() + BODY_MS;
  const replace = new Map<string, Record<string, string>>();
  let missing = false;
  for (const a of imgs) {
    const image: DeliveryImage = { url: a.src, asset_id: a['data-td-asset-id'] || null, alt: a.alt || null };
    if (!image.url) continue;
    let file = await findExisting(image, a['data-td-cms-media-id'] || null);
    if (!file && image.asset_id) {
      const left = deadline - Date.now();
      if (left > 500) {
        const got = await download(image, hosts, left, title);
        if (got.ok) file = got.file;
        else {
          notes.push(got.message || "image failed");
          if (got.reason !== 'host') missing = true;
        }
      } else missing = true;
    }
    if (file) {
      await recordAsset(file.id, image);
      replace.set(a.src, {
        ...a,
        src: await absoluteFileUrl(file),
        'data-td-cms-media-id': String(file.id),
        ...(file.width ? { width: String(file.width) } : {}),
        ...(file.height ? { height: String(file.height) } : {}),
      });
    }
  }
  if (missing && articleId) {
    await enqueue('image-retry', { article_id: articleId }, { delaySeconds: 60, uniqueKey: `image-retry:${articleId}` });
  }
  if (!replace.size) return html;
  return sanitizeArticleHtml(html, { rewriteImage: (attribs) => replace.get(attribs.src) });
}

// The image retry (complete-integration.md, Background jobs): download first with the longer
// limit, then take the article's lock, read the post again and write.
registerJob('image-retry', async ({ article_id }: { article_id: string }) => {
  const s = await getSettings();
  const t = target(s);
  const rec = await articles().findOne({ where: { article_id } });
  if (!rec?.document_id) return { done: true };
  const draft = await getDraft(t, rec.document_id);
  if (!draft) return { done: true };
  const hosts = await imageHosts();
  const title = plainText(getPath(draft, t.fields.title)) || 'image';

  // Download first, outside the lock.
  const pending = rec.state?.pending_featured as DeliveryImage | undefined;
  let cover: any = null;
  if (pending && t.fields.featuredImage) {
    cover = await findExisting(pending);
    if (!cover) {
      const got = await download(pending, hosts, 60_000, title);
      if (got.ok) cover = got.file;
      else await log('delivery', `Image retry failed: ${got.message || "unknown"}`, { articleId: article_id, level: 'warn' });
    }
  }
  const figures = rec.source_html ? await convertFigures(rec.source_html, hosts, title, [], '') : null;

  const result = await withLock(`article:${article_id}`, 20_000, 60_000, () =>
    internal.run({ reason: 'delivery' }, async () => {
      const fresh = await articles().findOne({ where: { article_id } });
      if (!fresh) return true;
      const now = await getDraft(t, fresh.document_id);
      const pub = await getPublished(t, fresh.document_id);
      if (!now) return true;
      if (cover && t.fields.featuredImage) {
        const has = getPath(pub || now, t.fields.featuredImage);
        if (!has) {
          if (pub) await fillPublic(t, fresh.document_id, { [t.fields.featuredImage]: cover.id });
          else await updateDraft(t, fresh.document_id, { [t.fields.featuredImage]: cover.id });
          await recordAsset(cover.id, pending!);
        }
      }
      if (!pub && figures && figures !== fresh.source_html && t.fields.body && getPath(now, t.fields.body) === fresh.rendered_html) {
        const rendered = await renderFor(s, t, fresh, figures);
        await updateDraft(t, fresh.document_id, { [t.fields.body]: rendered });
        await articles().update({ where: { id: fresh.id }, data: { source_html: figures, rendered_html: rendered } });
      }
      const state = { ...(fresh.state || {}) };
      if (cover && pending) state.featured = { asset_id: pending.asset_id || null, url: pending.url, file_id: cover.id };
      delete state.pending_featured;
      await articles().update({ where: { id: fresh.id }, data: { state } });
      return true;
    })
  );
  return result.ok ? { done: true } : { retryInSeconds: 120, error: 'article busy' };
});
