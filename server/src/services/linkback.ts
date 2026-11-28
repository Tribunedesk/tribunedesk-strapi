import { st } from '../strapi';
import { UUID } from '../lib/publication';
import { call, isRetryable, ApiUnavailable } from './api';
import { enqueue, registerJob, runDue, type JobOutcome } from './jobs';
import { getPath, getPublished, permalinkOf, target, type Target } from './posts';
import { getSettings, getState, setState, type Settings } from './settings';
import { articles, repairEarlierPosts } from './content';
import { log } from './log';

// Level 2, the link back (guide/2-link-back.md; guide/complete-integration.md, "When a post
// becomes public" and "Reporting addresses").

// The retries of the WordPress plugin 2.8.1: more than a day, waiting longer each time.
const RETRY_SECONDS = [300, 900, 3600, 10_800, 21_600, 54_000];

export function socialFlagOf(t: Target, doc: any): boolean | undefined {
  if (!t.fields.socialExclude) return undefined;
  const v = getPath(doc, t.fields.socialExclude);
  return v === true || v === 1 || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

export async function itemFor(s: Settings, t: Target, rec: any) {
  const pub = rec?.document_id ? await getPublished(t, rec.document_id) : null;
  if (!pub) return null;
  const url = permalinkOf(s, t, pub);
  if (!url || !UUID.test(rec.article_id)) return null;
  const social = socialFlagOf(t, pub);
  const published = pub.publishedAt ? new Date(pub.publishedAt).toISOString() : new Date().toISOString();
  return {
    article_id: rec.article_id.toLowerCase(),
    url,
    published_at: published,
    ...(social !== undefined ? { social_queue_exclude: social } : {}),
  };
}

// Sends one report now; the answer says what to do next.
async function sendReport(rec: any, attempts: number, force: boolean): Promise<JobOutcome> {
  const s = await getSettings();
  const t = target(s);
  const item = await itemFor(s, t, rec);
  if (!item) return { done: true };
  const social = (item as any).social_queue_exclude;
  if (!force && rec.reported_url === item.url && (social === undefined || rec.reported_social === social)) {
    return { done: true };
  }
  let res;
  try {
    res = await call('POST', '/v3/cms/articles/published', { items: [item] }, 5000);
  } catch (error) {
    if (error instanceof ApiUnavailable) {
      await log('delivery', `Link back not sent: ${error.message} A token with articles:write is needed.`, { articleId: rec.article_id, level: 'warn' });
      return { done: true };
    }
    return retry(attempts, null, `network error: ${(error as Error).message}`);
  }
  if (res.status === 200) {
    const result = res.json?.results?.[0]?.status || res.json?.results?.[0]?.result || 'ok';
    if (result === 'ok') {
      await articles().update({ where: { id: rec.id }, data: { reported_url: item.url, reported_social: social ?? null } });
      await log('delivery', `Link back sent: ${item.url}`, { articleId: rec.article_id });
    } else {
      // not_found and invalid_url are different faults, logged and not retried unchanged.
      await log('delivery', `Link back answered ${result} for ${item.url}`, { articleId: rec.article_id, level: 'warn' });
    }
    return { done: true };
  }
  if (isRetryable(res.status)) return retry(attempts, res.retryAfter, `HTTP ${res.status}`);
  await log('delivery', `Link back refused with HTTP ${res.status} (${res.json?.code || 'no code'}).`, { articleId: rec.article_id, level: 'warn' });
  return { done: true };
}

function retry(attempts: number, retryAfter: number | null, error: string): JobOutcome {
  if (attempts >= RETRY_SECONDS.length) return { retryInSeconds: -1, error };
  return { retryInSeconds: Math.max(RETRY_SECONDS[attempts], retryAfter || 0), error };
}

registerJob('linkback', async (payload: { article_id: string; attempts?: number; force?: boolean }) => {
  const rec = await articles().findOne({ where: { article_id: payload.article_id } });
  if (!rec) return { done: true };
  const job = await st().db.query('tribunedesk::job').findOne({ where: { unique_key: `linkback:${payload.article_id}` } });
  return sendReport(rec, job?.attempts || 0, Boolean(payload.force));
});

// Called after Strapi published posts (by an editor, bulk publishing, the scheduler or the
// API). Reports go through the queue; a single publication waits for its report at most
// about 5 seconds, so publishing never blocks on Tribune Desk.
export async function afterPublished(documentIds: string[], opts: { inDelivery?: boolean; wait?: boolean; force?: boolean } = {}) {
  const s = await getSettings();
  const t = target(s);
  for (const documentId of documentIds) {
    const rec = await articles().findOne({ where: { document_id: documentId } });
    if (!rec) continue;
    await repairEarlierPosts(s, t, rec.article_id);
    if (opts.inDelivery) continue;
    await enqueue('linkback', { article_id: rec.article_id, force: Boolean(opts.force) }, { uniqueKey: `linkback:${rec.article_id}` });
  }
  if (opts.wait && documentIds.length === 1) {
    await Promise.race([
      runDue({ types: ['linkback'] }),
      new Promise((r) => setTimeout(r, 5000)),
    ]).catch(() => undefined);
  }
}

// Posts that were public before the integration had its token, 100 per request, oldest
// first, with a cursor so an interrupted backfill goes on.
export async function backfill(): Promise<string> {
  const s = await getSettings();
  const t = target(s);
  let cursor = await getState<number>('linkback-backfill', 0);
  let sent = 0;
  for (;;) {
    const rows = await articles().findMany({ where: { id: { $gt: cursor }, reported_url: { $null: true } }, orderBy: { id: 'asc' }, limit: 100 });
    if (!rows.length) break;
    const items = [] as any[];
    for (const rec of rows) {
      const item = await itemFor(s, t, rec);
      if (item) items.push({ rec, item });
    }
    if (items.length) {
      const res = await call('POST', '/v3/cms/articles/published', { items: items.map((x) => x.item) }, 30_000);
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, (res.retryAfter || 5) * 1000));
        continue;
      }
      if (res.status !== 200) {
        await setState('linkback-backfill', cursor);
        return `Backfill stopped at HTTP ${res.status}; it goes on from here next time.`;
      }
      for (const [i, { rec, item }] of items.entries()) {
        if ((res.json?.results?.[i]?.status || 'ok') === 'ok') {
          await articles().update({ where: { id: rec.id }, data: { reported_url: item.url, reported_social: item.social_queue_exclude ?? null } });
          sent += 1;
        }
      }
    }
    cursor = rows[rows.length - 1].id;
    await setState('linkback-backfill', cursor);
  }
  await setState('linkback-backfill', 0);
  return `Backfill sent ${sent} address(es).`;
}
