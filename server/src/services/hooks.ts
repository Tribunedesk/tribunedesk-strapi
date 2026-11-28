import { st, isInternal } from '../strapi';
import { getSettings } from './settings';
import { target, publish, type Target } from './posts';
import { articles, resolveOwnLinks } from './content';
import { afterPublished } from './linkback';
import { queueTermChange, termTargets, type Taxonomy } from './taxonomy';
import { runDue } from './jobs';
import { withLock } from './lock';
import { log } from './log';

// Watches Strapi's Document Service: publishing a post made from a delivery runs the steps of
// guide/complete-integration.md, "When a post becomes public", and a change of a category or a
// tag goes to the queue of single changes ("Sending and setting terms").

let cached: { at: number; t: Target | null; terms: Record<Taxonomy, string | null> } | null = null;

async function targets() {
  if (cached && Date.now() - cached.at < 10_000) return cached;
  try {
    const t = target(await getSettings());
    cached = { at: Date.now(), t, terms: termTargets(t) };
  } catch {
    cached = { at: Date.now(), t: null, terms: { category: null, tag: null } };
  }
  return cached;
}

export const forgetTargets = () => {
  cached = null;
};

export function registerDocumentHooks(strapi: any) {
  strapi.documents.use(async (ctx: any, next: () => Promise<any>) => {
    const { t, terms } = await targets();
    const isPost = t && ctx.uid === t.uid;
    const taxonomy = (Object.entries(terms).find(([, uid]) => uid && uid === ctx.uid)?.[0] || null) as Taxonomy | null;

    if (isPost && ctx.action === 'publish' && !isInternal('delivery') && ctx.params?.documentId) {
      const s = await getSettings();
      await resolveOwnLinks(s, t!, ctx.params.documentId).catch((error) =>
        log('delivery', `Could not resolve links before publishing: ${(error as Error).message}`, { level: 'warn' })
      );
    }

    let before: any = null;
    if (taxonomy && ctx.action === 'delete' && ctx.params?.documentId) {
      before = await st().db.query(ctx.uid).findOne({ where: { documentId: ctx.params.documentId } });
    }

    const result = await next();

    try {
      if (isPost && ctx.action === 'publish' && !isInternal('delivery')) {
        const ids = [ctx.params?.documentId || result?.documentId].filter(Boolean);
        await afterPublished(ids);
        // Report after the editor's request (and its transaction) is done.
        setTimeout(() => void runDue({ types: ['linkback'] }).catch(() => undefined), 1500);
      }
      if (taxonomy && ['create', 'update', 'publish'].includes(ctx.action)) {
        const doc = result?.entries?.[0] || result;
        if (doc?.documentId) await queueTermChange(taxonomy, doc, false);
      }
      if (taxonomy && ctx.action === 'delete' && before) await queueTermChange(taxonomy, before, true);
    } catch (error) {
      await log('delivery', `Hook failed: ${(error as Error).message}`, { level: 'warn' });
    }
    return result;
  });
}

// Scheduled posts: Strapi has no scheduler of its own for drafts, so the plugin publishes
// posts whose time came, through the same Document Service an editor uses, and the publish
// hook above reports them (complete-integration.md, Background jobs, "Scheduled publishing").
export async function publishDue() {
  const due = await articles().findMany({ where: { scheduled_at: { $lte: new Date() } }, limit: 20 });
  if (!due.length) return;
  const s = await getSettings();
  const t = target(s);
  for (const rec of due) {
    await withLock(`article:${rec.article_id}`, 2000, 60_000, async () => {
      const fresh = await articles().findOne({ where: { id: rec.id } });
      if (!fresh?.scheduled_at || new Date(fresh.scheduled_at) > new Date()) return;
      await articles().update({ where: { id: rec.id }, data: { scheduled_at: null } });
      try {
        await publish(t, rec.document_id);
        await log('delivery', 'Published at its scheduled time.', { articleId: rec.article_id });
      } catch (error) {
        await log('delivery', `Scheduled publishing failed: ${(error as Error).message}`, { articleId: rec.article_id, level: 'error' });
      }
    });
  }
}
