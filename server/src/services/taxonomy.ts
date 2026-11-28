import { randomUUID } from 'node:crypto';
import { st } from '../strapi';
import { UID } from '../models';
import { call, isRetryable } from './api';
import { attributeAt, relationValue, target, type Target } from './posts';
import { getSettings, getState, setState, type Settings } from './settings';
import { withLock } from './lock';
import { log } from './log';
import { plainText } from '../lib/sanitize';

// Categories and tags (guide/3-full-content.md, "Categories and tags";
// guide/complete-integration.md, "Sending and setting terms").

export type Taxonomy = 'category' | 'tag';
const KEY: Record<Taxonomy, 'categories' | 'tags'> = { category: 'categories', tag: 'tags' };

export function termTargets(t: Target): Record<Taxonomy, string | null> {
  const of = (path?: string) => {
    const attr = path ? attributeAt(t.ct, path) : null;
    return attr?.type === 'relation' ? (attr.target as string) : null;
  };
  return { category: of(t.fields.categories), tag: of(t.fields.tags) };
}

const nameOf = (s: Settings, term: any) => plainText(term?.[s.termNameField] ?? '');

async function findTerm(s: Settings, uid: string, item: { cms_term_id?: unknown; name?: unknown }) {
  const q = st().db.query(uid);
  const dp = st().contentType(uid)?.options?.draftAndPublish;
  const base = dp ? { publishedAt: { $notNull: true } } : {};
  if (typeof item.cms_term_id === 'string' && item.cms_term_id) {
    const byId = await q.findOne({ where: { ...base, documentId: item.cms_term_id } });
    if (byId) return byId;
  }
  if (typeof item.name === 'string' && item.name.trim()) {
    return q.findOne({ where: { ...base, [s.termNameField]: { $eqi: item.name.trim() } } });
  }
  return null;
}

export type TermsOutcome = {
  data: Record<string, any>;
  ignored: { name: string; reason: string }[];
};

// Sets exactly the terms a delivery names; a missing key leaves that taxonomy alone, an
// empty list clears it, a non-empty list of which nothing was found leaves it alone. A term
// is never created.
export async function termsForDelivery(s: Settings, t: Target, taxonomy: any): Promise<TermsOutcome> {
  const out: TermsOutcome = { data: {}, ignored: [] };
  if (!taxonomy || typeof taxonomy !== 'object') return out;
  const targets = termTargets(t);
  for (const tax of ['category', 'tag'] as Taxonomy[]) {
    const list = taxonomy[KEY[tax]];
    const uid = targets[tax];
    if (!Array.isArray(list) || !uid) continue;
    const other = targets[tax === 'category' ? 'tag' : 'category'];
    const found: string[] = [];
    let named = 0;
    for (const item of list) {
      if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
      named += 1;
      const term = await findTerm(s, uid, item);
      if (term) {
        if (!found.includes(term.documentId)) found.push(term.documentId);
      } else if (other && other !== uid && (await findTerm(s, other, item))) {
        out.ignored.push({ name: item.name, reason: 'wrong_taxonomy' });
      } else {
        out.ignored.push({ name: item.name, reason: 'unknown_term' });
      }
    }
    if (named > 0 && found.length === 0) continue;
    const key = tax === 'category' ? 'categories' : 'tags';
    out.data[t.fields[key]!] = relationValue(t, key, found);
  }
  return out;
}

export function termsOnPost(s: Settings, t: Target, doc: any) {
  const list = (path?: string) => {
    if (!path) return [];
    const v = doc?.[path];
    const arr = Array.isArray(v) ? v : v ? [v] : [];
    return arr.map((term: any) => ({ cms_term_id: String(term.documentId), name: nameOf(s, term) }));
  };
  return { categories: list(t.fields.categories), tags: list(t.fields.tags) };
}

// --- Sending the CMS's terms ---------------------------------------------------------

async function allTerms(s: Settings, t: Target) {
  const targets = termTargets(t);
  const items: any[] = [];
  for (const tax of ['category', 'tag'] as Taxonomy[]) {
    const uid = targets[tax];
    if (!uid) continue;
    const dp = st().contentType(uid)?.options?.draftAndPublish;
    const rows = await st().db.query(uid).findMany({
      where: dp ? { publishedAt: { $notNull: true } } : {},
      orderBy: { id: 'asc' },
    });
    for (const row of rows) {
      const name = nameOf(s, row);
      if (!name) continue;
      items.push({ taxonomy: tax, cms_term_id: String(row.documentId), name, ...(row.slug ? { slug: String(row.slug) } : {}) });
    }
  }
  return items;
}

type RunState = { run_id: string; started_at: number; position: number } | null;

// One full run: pages of up to 1000, one run_id, is_last on the last; the position is kept
// after each accepted page and a run open 23 hours starts over.
export async function fullRun(): Promise<{ ok: boolean; pages: number; message: string }> {
  const result = await withLock('taxonomy-run', 0, 30 * 60_000, async () => {
    const s = await getSettings();
    const t = target(s);
    const items = await allTerms(s, t);
    let run = await getState<RunState>('taxonomy-run', null);
    if (!run || Date.now() - run.started_at > 23 * 3600_000 || run.position > items.length) {
      run = { run_id: randomUUID(), started_at: Date.now(), position: 0 };
    }
    let pages = 0;
    for (;;) {
      const page = items.slice(run.position, run.position + 1000);
      const isLast = run.position + page.length >= items.length;
      const res = await call('POST', '/v3/cms/taxonomy/terms', { run_id: run.run_id, items: page, is_last: isLast }, 30_000);
      if (res.status === 409) {
        // The run was abandoned or expired: start a new one next time.
        await setState('taxonomy-run', null);
        return { ok: false, pages, message: 'The category run was refused (409); a new run starts next time.' };
      }
      if (res.status !== 200) {
        await setState('taxonomy-run', run);
        return { ok: false, pages, message: `The category run stopped at HTTP ${res.status}.` };
      }
      pages += 1;
      run.position += page.length;
      if (isLast) {
        await setState('taxonomy-run', null);
        await setState('taxonomy-last-full', Date.now());
        return { ok: true, pages, message: `Sent ${items.length} categories and tags in ${pages} page(s).` };
      }
      await setState('taxonomy-run', run);
    }
  });
  if (!result.ok) return { ok: false, pages: 0, message: 'Another category run is in progress.' };
  await log('delivery', result.value.message, { level: result.value.ok ? 'info' : 'warn' });
  return result.value;
}

export async function queueTermChange(tax: Taxonomy, term: any, deleted: boolean) {
  const s = await getSettings();
  const name = nameOf(s, term);
  if (!name || !term?.documentId) return;
  const q = st().db.query(UID.termChange);
  await q.create({
    data: { taxonomy: tax, cms_term_id: String(term.documentId), name, slug: term.slug ? String(term.slug) : null, deleted, created_at: new Date() },
  });
  if ((await q.count()) > 5000) {
    // The daily full run makes up for dropped changes.
    const old = await q.findMany({ orderBy: { id: 'asc' }, limit: 1000, select: ['id'] });
    await q.deleteMany({ where: { id: { $in: old.map((r: any) => r.id) } } });
  }
}

export async function sendTermChanges(): Promise<void> {
  const q = st().db.query(UID.termChange);
  const rows = await q.findMany({ orderBy: { id: 'asc' }, limit: 1000 });
  if (!rows.length) return;
  const items = rows.map((r: any) => ({
    taxonomy: r.taxonomy,
    cms_term_id: r.cms_term_id,
    name: r.name,
    ...(r.slug ? { slug: r.slug } : {}),
    ...(r.deleted ? { deleted: true } : {}),
  }));
  try {
    const res = await call('POST', '/v3/cms/taxonomy/terms', { items }, 15_000);
    if (res.status === 200) {
      await q.deleteMany({ where: { id: { $in: rows.map((r: any) => r.id) } } });
    } else if (!isRetryable(res.status) && res.status !== 403 && res.status !== 501) {
      await log('delivery', `Category changes refused (HTTP ${res.status}); the next full run carries them.`, { level: 'warn' });
      await q.deleteMany({ where: { id: { $in: rows.map((r: any) => r.id) } } });
    }
  } catch (error) {
    await log('delivery', `Category changes not sent: ${(error as Error).message}`, { level: 'warn' });
  }
}
