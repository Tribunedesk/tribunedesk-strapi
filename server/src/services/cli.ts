import { st } from '../strapi';
import { getSettings } from './settings';
import { target, getDraft, getPublished, getPath, permalinkOf, publish } from './posts';
import { articles, readMoreOf } from './content';
import { authorName } from './authors';
import { termsOnPost, fullRun } from './taxonomy';
import { absoluteFileUrl } from './images';
import { runDue } from './jobs';
import { afterPublished } from './linkback';
import * as media from './media';

// The developer commands `tdkit check` calls (kit README, "The commands your integration
// provides"). They run as `npx tribunedesk <command>` in the Strapi project: development
// tools, not part of the admin.

async function inspect(articleId: string) {
  const s = await getSettings();
  const t = target(s);
  const rec = await articles().findOne({ where: { article_id: articleId.toLowerCase() } });
  if (!rec?.document_id) return null;
  const draft = await getDraft(t, rec.document_id);
  if (!draft) return null;
  const pub = await getPublished(t, rec.document_id);
  const doc = pub || draft;
  const cover = getPath(doc, t.fields.featuredImage);
  const author = getPath(doc, t.fields.author);
  const label = pub && t.fields.aiProvenance ? getPath(pub, t.fields.aiProvenance) : pub ? rec.state?.ai_provenance : null;
  const terms = termsOnPost(s, t, doc);
  return {
    cms_post_id: rec.document_id,
    title: getPath(doc, t.fields.title) ?? null,
    html: getPath(doc, t.fields.body) ?? null,
    excerpt: getPath(doc, t.fields.excerpt) ?? null,
    status: pub ? 'published' : rec.scheduled_at ? 'scheduled' : 'draft',
    featured_image_url: cover ? await absoluteFileUrl(cover) : null,
    permalink: pub ? permalinkOf(s, t, pub) : null,
    seo_title: getPath(doc, t.fields.seoTitle) ?? null,
    meta_description: getPath(doc, t.fields.metaDescription) ?? null,
    language: doc.locale || rec.state?.language || null,
    author: authorName(s, author) || null,
    read_more: await readMoreOf(s, t, rec.article_id),
    ai_provenance_jws: label?.jws ?? null,
    categories: terms.categories.map((x) => x.name),
    tags: terms.tags.map((x) => x.name),
  };
}

// Publishes the post the way an editor does (the Document Service, so the publish hook
// runs), then sends the link back before exiting.
async function publishPost(articleId: string) {
  const s = await getSettings();
  const t = target(s);
  const rec = await articles().findOne({ where: { article_id: articleId.toLowerCase() } });
  if (!rec?.document_id) throw new Error(`No post for article ${articleId}.`);
  await articles().update({ where: { id: rec.id }, data: { scheduled_at: null } });
  await publish(t, rec.document_id);
  await afterPublished([rec.document_id], { force: true });
  await runDue({ types: ['linkback'], where: { unique_key: `linkback:${rec.article_id}` } });
  return { published: rec.document_id };
}

export async function run(argv: string[]): Promise<unknown> {
  const [command, ...args] = argv;
  switch (command) {
    case 'inspect':
      return inspect(args[0]);
    case 'publish':
      return publishPost(args[0]);
    case 'taxonomy-sync': {
      const r = await fullRun();
      if (!r.ok) throw new Error(r.message);
      return r;
    }
    case 'sync':
      return media.syncCycle();
    case 'media-inspect':
      return media.inspect(args[0]);
    case 'media-add':
      return media.addFile(args[0]);
    case 'media-edit':
      return media.editField(args[0], args[1], args.slice(2).join(' '));
    case 'media-delete':
      return media.deleteFile(args[0]);
    case 'reset':
      return media.reset();
    case 'jobs':
      return { ran: await runDue({}) };
    default:
      throw new Error(
        `Unknown command "${command}". Commands: inspect, publish, taxonomy-sync, sync, media-inspect, media-add, media-edit, media-delete, reset, jobs.`
      );
  }
}

export const strapiInstance = () => st();
