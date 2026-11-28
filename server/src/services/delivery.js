"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.receive = receive;
const strapi_1 = require("../strapi");
const signature_1 = require("../lib/signature");
const sanitize_1 = require("../lib/sanitize");
const publication_1 = require("../lib/publication");
const settings_1 = require("./settings");
const lock_1 = require("./lock");
const log_1 = require("./log");
const posts_1 = require("./posts");
const content_1 = require("./content");
const authors_1 = require("./authors");
const taxonomy_1 = require("./taxonomy");
const images_1 = require("./images");
const jobs_1 = require("./jobs");
const linkback_1 = require("./linkback");
// One delivery, step by step (guide/complete-integration.md, "One delivery, step by step").
// Budgets that keep the answer within Tribune Desk's 30 seconds (guide/1-article-delivery.md,
// "Your answer"): the wait for another attempt of the same article, then the images.
const LOCK_WAIT_MS = 8000;
const FEATURED_MS = 10000;
const BODY_MS = 8000;
async function receive(raw, headers) {
    const s = await (0, settings_1.getSettings)();
    const secrets = (0, settings_1.secretsOf)(s);
    if (!secrets.length) {
        await (0, log_1.log)('delivery', 'Delivery refused: no signing secret is set (TD_WEBHOOK_SECRET or the settings).', { level: 'error' });
        return { status: 401, body: { error: 'signature' } };
    }
    const ok = (0, signature_1.verifySignature)(secrets, {
        id: headers['webhook-id'],
        timestamp: headers['webhook-timestamp'],
        signature: headers['webhook-signature'],
    }, raw);
    if (!ok) {
        await (0, log_1.log)('delivery', 'Delivery refused: the signature does not verify or the clock is more than 5 minutes off.', { level: 'warn' });
        return { status: 401, body: { error: 'signature' } };
    }
    let body;
    try {
        body = JSON.parse(raw.toString('utf8'));
    }
    catch {
        return { status: 400, body: { error: 'invalid JSON' } };
    }
    if (!body || typeof body.article_id !== 'string' || !body.article_id || typeof body.html !== 'string') {
        return { status: 400, body: { error: 'article_id and html are required' } };
    }
    const articleId = body.article_id.toLowerCase();
    const deliveryId = headers['x-delivery-id'] || headers['webhook-id'] || null;
    try {
        const result = await (0, lock_1.withLock)(`article:${articleId}`, LOCK_WAIT_MS, 60000, () => strapi_1.internal.run({ reason: 'delivery' }, () => apply(s, body, articleId, deliveryId)));
        if (!result.ok) {
            await (0, log_1.log)('delivery', 'Another attempt of this article is being written; Tribune Desk tries again.', { articleId, level: 'warn' });
            return { status: 503, body: { error: 'busy' } };
        }
        return { status: 200, body: result.value };
    }
    catch (error) {
        await (0, log_1.log)('delivery', `Delivery failed: ${error.message}`, { articleId, level: 'error' });
        (0, strapi_1.st)().log.error(error);
        return { status: 500, body: { error: 'internal error' } };
    }
}
async function stateOf(t, rec, documentId) {
    const pub = await (0, posts_1.getPublished)(t, documentId);
    if (pub)
        return { status: 'published', at: new Date(pub.publishedAt) };
    if (rec === null || rec === void 0 ? void 0 : rec.scheduled_at)
        return { status: 'scheduled', at: new Date(rec.scheduled_at) };
    return { status: 'draft' };
}
async function answerFor(s, t, rec, documentId, status, extra = {}) {
    const state = await stateOf(t, rec, documentId);
    const out = {
        cms_post_id: documentId,
        status,
        edit_url: (0, posts_1.editUrlOf)(s, t, documentId),
        publication: (0, publication_1.answerOf)(state),
        ...extra,
    };
    if (state.status === 'published') {
        const pub = await (0, posts_1.getPublished)(t, documentId);
        out.permalink = (0, posts_1.permalinkOf)(s, t, pub);
        const social = (0, linkback_1.socialFlagOf)(t, pub);
        if (social !== undefined)
            out.social_queue_exclude = social;
    }
    return out;
}
function mainImage(body) {
    const img = body.featured_image || (Array.isArray(body.generated_images) ? body.generated_images[0] : null);
    return img && typeof img.url === 'string' ? img : null;
}
async function apply(s, body, articleId, deliveryId) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m;
    const t = (0, posts_1.target)(s);
    let rec = await (0, content_1.articles)().findOne({ where: { article_id: articleId } });
    let draft = (rec === null || rec === void 0 ? void 0 : rec.document_id) ? await (0, posts_1.getDraft)(t, rec.document_id) : null;
    // An older send that arrives after a newer one changes nothing (guide 1, Order of sends).
    if (rec && draft && (0, publication_1.isOlder)(body.sent_at, rec.sent_at)) {
        return answerFor(s, t, rec, draft.documentId, 'updated');
    }
    const published = draft ? await (0, posts_1.getPublished)(t, draft.documentId) : null;
    const isNew = !draft;
    const isPublic = Boolean(published);
    const prefix = typeof body.link_placeholder_prefix === 'string' && body.link_placeholder_prefix ? body.link_placeholder_prefix : null;
    const hosts = await (0, images_1.imageHosts)();
    const title = (0, sanitize_1.plainText)(body.title) || (0, sanitize_1.plainText)(body.topic) || 'Untitled';
    const data = {};
    const images = {};
    const notes = [];
    let pendingFeatured = null;
    // Body: filter, convert library figures, then resolve internal links.
    let source = null;
    if (!isPublic) {
        const filtered = (0, sanitize_1.sanitizeArticleHtml)(body.html);
        source = await convertFigures(filtered, hosts, title, notes, articleId);
    }
    // The featured image (complete-integration.md, "What each send changes").
    const img = mainImage(body);
    const currentCover = (0, posts_1.getPath)(draft, t.fields.featuredImage);
    const lastSet = ((_a = rec === null || rec === void 0 ? void 0 : rec.state) === null || _a === void 0 ? void 0 : _a.featured) || null;
    let wantImage = false;
    if (img && t.fields.featuredImage) {
        if (isNew)
            wantImage = true;
        else if (isPublic)
            wantImage = !(0, posts_1.getPath)(published, t.fields.featuredImage);
        else {
            const differs = !lastSet || (img.asset_id ? lastSet.asset_id !== img.asset_id : lastSet.url !== img.url);
            const editorChose = currentCover && (lastSet === null || lastSet === void 0 ? void 0 : lastSet.file_id) && currentCover.id !== lastSet.file_id;
            const editorChoseWithoutUs = currentCover && !(lastSet === null || lastSet === void 0 ? void 0 : lastSet.file_id);
            wantImage = (differs && !editorChose && !editorChoseWithoutUs) || (!currentCover && !editorChose);
        }
    }
    if (wantImage && img) {
        const found = await (0, images_1.findExisting)(img, (_c = (_b = img.cms_attachment_id) !== null && _b !== void 0 ? _b : img.cms_media_id) !== null && _c !== void 0 ? _c : null);
        if (found) {
            await (0, images_1.recordAsset)(found.id, img);
            images.file = found;
        }
        else {
            const got = await (0, images_1.download)(img, hosts, FEATURED_MS, title);
            if (got.ok)
                images.file = got.file;
            else {
                notes.push(got.message || "image failed");
                if (got.reason !== 'host') {
                    pendingFeatured = img;
                    await (0, jobs_1.enqueue)('image-retry', { article_id: articleId }, { delaySeconds: 60, uniqueKey: `image-retry:${articleId}` });
                }
            }
        }
        images.delivered = img;
    }
    // SEO fields fill only empty values (complete-integration.md, "SEO and other fields").
    const seo = [
        ['seoTitle', body.seo_title],
        ['metaDescription', body.meta_description],
        ['focusKeyphrase', body.focus_keyphrase],
    ];
    const seoData = {};
    const current = published || draft;
    for (const [key, value] of seo) {
        const text = (0, sanitize_1.plainText)(value);
        if (!text || !t.fields[key])
            continue;
        if (isNew || !String((_d = (0, posts_1.getPath)(current, t.fields[key])) !== null && _d !== void 0 ? _d : '').trim())
            (0, posts_1.setPath)(t, seoData, current, key, text);
    }
    let status;
    let documentId;
    let terms = { data: {}, ignored: [] };
    if (isPublic) {
        // A public post keeps its title, body and author; it gets a late featured image and
        // empty SEO fields (the right column of "What each send changes").
        documentId = draft.documentId;
        const fill = { ...seoData };
        if (images.file && t.fields.featuredImage)
            fill[t.fields.featuredImage] = images.file.id;
        await (0, posts_1.fillPublic)(t, documentId, fill);
        status = 'skipped_already_published';
    }
    else {
        (0, posts_1.setPath)(t, data, draft, 'title', title);
        const excerpt = (0, sanitize_1.plainText)(s.teaserAsExcerpt && body.facebook_teaser ? body.facebook_teaser : body.excerpt);
        if (excerpt && (isNew || !String((_e = (0, posts_1.getPath)(draft, t.fields.excerpt)) !== null && _e !== void 0 ? _e : '').trim()))
            (0, posts_1.setPath)(t, data, draft, 'excerpt', excerpt);
        Object.assign(data, mergeComponents(data, seoData));
        const author = await (0, authors_1.chooseAuthor)(s, t, body);
        if (author && t.fields.author)
            data[t.fields.author] = (0, posts_1.relationValue)(t, 'author', [author]);
        if (t.fields.aiProvenance) {
            // An old signature next to new text looks like a forgery: a null label removes it.
            data[t.fields.aiProvenance] = readableLabel(body.ai_provenance);
        }
        terms = await (0, taxonomy_1.termsForDelivery)(s, t, body.taxonomy);
        Object.assign(data, terms.data);
        if (images.file && t.fields.featuredImage)
            data[t.fields.featuredImage] = images.file.id;
        // Placeholders resolved against the posts that are public now.
        const recLike = { state: { link_prefix: prefix } };
        const rendered = await (0, content_1.renderFor)(s, t, recLike, source);
        if (t.fields.body)
            data[t.fields.body] = rendered;
        if (isNew) {
            const slug = await (0, posts_1.uniqueSlug)(t, title);
            if (slug && t.fields.slug)
                data[t.fields.slug] = slug;
            const doc = await (0, posts_1.create)(t, data, await localeFor(t, body.language, notes));
            documentId = doc.documentId;
            status = 'created';
        }
        else {
            documentId = draft.documentId;
            await (0, posts_1.updateDraft)(t, documentId, data);
            status = 'updated';
        }
        source = source;
        const row = {
            article_id: articleId,
            document_id: documentId,
            source_html: source,
            rendered_html: rendered,
            link_targets: ` ${(0, content_1.placeholderIds)(source, prefix).join(' ')} `,
        };
        rec = rec ? await (0, content_1.articles)().update({ where: { id: rec.id }, data: row }) : await (0, content_1.articles)().create({ data: { ...row, state: {} } });
    }
    // Store what this send set, the AI label and the links data, then sent_at.
    const state = {
        ...(rec.state || {}),
        link_prefix: isPublic ? (_f = rec.state) === null || _f === void 0 ? void 0 : _f.link_prefix : prefix,
        internal_links: isPublic ? (_g = rec.state) === null || _g === void 0 ? void 0 : _g.internal_links : Array.isArray(body.internal_links) ? body.internal_links : [],
        ai_provenance: isPublic ? (_h = rec.state) === null || _h === void 0 ? void 0 : _h.ai_provenance : readableLabel(body.ai_provenance),
        language: (_k = (_j = rec.state) === null || _j === void 0 ? void 0 : _j.language) !== null && _k !== void 0 ? _k : (typeof body.language === 'string' ? body.language : null),
        featured: images.delivered && images.file
            ? { asset_id: images.delivered.asset_id || null, url: images.delivered.url, file_id: images.file.id }
            : ((_l = rec.state) === null || _l === void 0 ? void 0 : _l.featured) || null,
        pending_featured: pendingFeatured || (images.file ? null : ((_m = rec.state) === null || _m === void 0 ? void 0 : _m.pending_featured) || null),
    };
    rec = await (0, content_1.articles)().update({
        where: { id: rec.id },
        data: { state, sent_at: typeof body.sent_at === 'string' ? body.sent_at : rec.sent_at, delivery_id: deliveryId, updated_at: new Date() },
    });
    await (0, content_1.storeBacklinkSources)(articleId, body.backlink_sources);
    await (0, authors_1.remember)([body.sent_by, body.author]);
    // Publication (guide 1, Publication mode): a public post is never unpublished or moved.
    if (!isPublic) {
        const want = (0, publication_1.requestedMode)(body.publication, s.ignorePublicationMode);
        let mode = want.mode;
        if (mode === 'none')
            mode = isNew ? (s.publishImmediately ? 'publish' : 'draft') : 'keep';
        if (mode === 'publish') {
            await (0, posts_1.publish)(t, documentId);
            rec = await (0, content_1.articles)().update({ where: { id: rec.id }, data: { scheduled_at: null } });
            await (0, linkback_1.afterPublished)([documentId], { inDelivery: true });
            const pub = await (0, posts_1.getPublished)(t, documentId);
            const url = (0, posts_1.permalinkOf)(s, t, pub);
            const social = (0, linkback_1.socialFlagOf)(t, pub);
            rec = await (0, content_1.articles)().update({ where: { id: rec.id }, data: { reported_url: url, reported_social: social !== null && social !== void 0 ? social : null } });
        }
        else if (mode === 'schedule' && want.mode === 'schedule') {
            rec = await (0, content_1.articles)().update({ where: { id: rec.id }, data: { scheduled_at: want.at } });
        }
        else if (mode === 'draft') {
            rec = await (0, content_1.articles)().update({ where: { id: rec.id }, data: { scheduled_at: null } });
        }
    }
    if (notes.length)
        await (0, log_1.log)('delivery', notes.join('; '), { articleId, level: 'warn' });
    await (0, log_1.log)('delivery', `Received (${status}).`, { articleId });
    const extra = {};
    if (images.file && images.delivered) {
        extra.featured_image = {
            asset_id: images.delivered.asset_id || null,
            attachment_id: images.file.id,
            cms_media_id: String(images.file.id),
            url: await (0, images_1.absoluteFileUrl)(images.file),
        };
    }
    if (body.taxonomy && typeof body.taxonomy === 'object') {
        const after = await (0, posts_1.getDraft)(t, documentId);
        extra.taxonomy = { ...(0, taxonomy_1.termsOnPost)(s, t, after), ignored: terms.ignored };
    }
    return answerFor(s, t, rec, documentId, status, extra);
}
function mergeComponents(data, seoData) {
    const out = {};
    for (const [key, value] of Object.entries(seoData)) {
        out[key] = data[key] && typeof value === 'object' ? { ...data[key], ...value } : value;
    }
    return out;
}
function readableLabel(label) {
    if (!label || typeof label !== 'object' || typeof label.jws !== 'string' || !label.claims)
        return null;
    return { claims: label.claims, jws: label.jws };
}
// `language` is set only on a new post; a language the CMS does not have leaves the default.
async function localeFor(t, language, notes) {
    var _a, _b;
    if (!t.localized || typeof language !== 'string')
        return undefined;
    const locales = (await ((_b = (_a = (0, strapi_1.st)().plugin('i18n')) === null || _a === void 0 ? void 0 : _a.service('locales')) === null || _b === void 0 ? void 0 : _b.find())) || [];
    const match = locales.find((l) => String(l.code).toLowerCase() === language.toLowerCase());
    if (match)
        return match.code;
    notes.push(`language ${language} is not a locale of this site; the default locale is used`);
    return undefined;
}
// Library figures become the site's own images (complete-integration.md, "Images in
// detail", Body figures): a figure whose file we have keeps no download; one we do not
// have is downloaded only from image_hosts, within the body budget.
async function convertFigures(html, hosts, title, notes, articleId) {
    const imgs = (0, sanitize_1.imagesOf)(html).filter((a) => a['data-td-asset-id'] || a['data-td-cms-media-id']);
    if (!imgs.length)
        return html;
    const deadline = Date.now() + BODY_MS;
    const replace = new Map();
    let missing = false;
    for (const a of imgs) {
        const image = { url: a.src, asset_id: a['data-td-asset-id'] || null, alt: a.alt || null };
        if (!image.url)
            continue;
        let file = await (0, images_1.findExisting)(image, a['data-td-cms-media-id'] || null);
        if (!file && image.asset_id) {
            const left = deadline - Date.now();
            if (left > 500) {
                const got = await (0, images_1.download)(image, hosts, left, title);
                if (got.ok)
                    file = got.file;
                else {
                    notes.push(got.message || "image failed");
                    if (got.reason !== 'host')
                        missing = true;
                }
            }
            else
                missing = true;
        }
        if (file) {
            await (0, images_1.recordAsset)(file.id, image);
            replace.set(a.src, {
                ...a,
                src: await (0, images_1.absoluteFileUrl)(file),
                'data-td-cms-media-id': String(file.id),
                ...(file.width ? { width: String(file.width) } : {}),
                ...(file.height ? { height: String(file.height) } : {}),
            });
        }
    }
    if (missing && articleId) {
        await (0, jobs_1.enqueue)('image-retry', { article_id: articleId }, { delaySeconds: 60, uniqueKey: `image-retry:${articleId}` });
    }
    if (!replace.size)
        return html;
    return (0, sanitize_1.sanitizeArticleHtml)(html, { rewriteImage: (attribs) => replace.get(attribs.src) });
}
// The image retry (complete-integration.md, Background jobs): download first with the longer
// limit, then take the article's lock, read the post again and write.
(0, jobs_1.registerJob)('image-retry', async ({ article_id }) => {
    var _a;
    const s = await (0, settings_1.getSettings)();
    const t = (0, posts_1.target)(s);
    const rec = await (0, content_1.articles)().findOne({ where: { article_id } });
    if (!(rec === null || rec === void 0 ? void 0 : rec.document_id))
        return { done: true };
    const draft = await (0, posts_1.getDraft)(t, rec.document_id);
    if (!draft)
        return { done: true };
    const hosts = await (0, images_1.imageHosts)();
    const title = (0, sanitize_1.plainText)((0, posts_1.getPath)(draft, t.fields.title)) || 'image';
    // Download first, outside the lock.
    const pending = (_a = rec.state) === null || _a === void 0 ? void 0 : _a.pending_featured;
    let cover = null;
    if (pending && t.fields.featuredImage) {
        cover = await (0, images_1.findExisting)(pending);
        if (!cover) {
            const got = await (0, images_1.download)(pending, hosts, 60000, title);
            if (got.ok)
                cover = got.file;
            else
                await (0, log_1.log)('delivery', `Image retry failed: ${got.message || "unknown"}`, { articleId: article_id, level: 'warn' });
        }
    }
    const figures = rec.source_html ? await convertFigures(rec.source_html, hosts, title, [], '') : null;
    const result = await (0, lock_1.withLock)(`article:${article_id}`, 20000, 60000, () => strapi_1.internal.run({ reason: 'delivery' }, async () => {
        const fresh = await (0, content_1.articles)().findOne({ where: { article_id } });
        if (!fresh)
            return true;
        const now = await (0, posts_1.getDraft)(t, fresh.document_id);
        const pub = await (0, posts_1.getPublished)(t, fresh.document_id);
        if (!now)
            return true;
        if (cover && t.fields.featuredImage) {
            const has = (0, posts_1.getPath)(pub || now, t.fields.featuredImage);
            if (!has) {
                if (pub)
                    await (0, posts_1.fillPublic)(t, fresh.document_id, { [t.fields.featuredImage]: cover.id });
                else
                    await (0, posts_1.updateDraft)(t, fresh.document_id, { [t.fields.featuredImage]: cover.id });
                await (0, images_1.recordAsset)(cover.id, pending);
            }
        }
        if (!pub && figures && figures !== fresh.source_html && t.fields.body && (0, posts_1.getPath)(now, t.fields.body) === fresh.rendered_html) {
            const rendered = await (0, content_1.renderFor)(s, t, fresh, figures);
            await (0, posts_1.updateDraft)(t, fresh.document_id, { [t.fields.body]: rendered });
            await (0, content_1.articles)().update({ where: { id: fresh.id }, data: { source_html: figures, rendered_html: rendered } });
        }
        const state = { ...(fresh.state || {}) };
        if (cover && pending)
            state.featured = { asset_id: pending.asset_id || null, url: pending.url, file_id: cover.id };
        delete state.pending_featured;
        await (0, content_1.articles)().update({ where: { id: fresh.id }, data: { state } });
        return true;
    }));
    return result.ok ? { done: true } : { retryInSeconds: 120, error: 'article busy' };
});
