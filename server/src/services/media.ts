import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { st, internal, isInternal } from '../strapi';
import { UID } from '../models';
import { call, isRetryable } from './api';
import { getSettings, getState, setState, type Settings } from './settings';
import { withLock } from './lock';
import { log } from './log';
import { absoluteFileUrl } from './images';
import { plainText } from '../lib/sanitize';

// Level 4, the media library (guide/4-media-library.md). Strapi's media library is
// `plugin::upload.file`; our id of a file (`cms_media_id`) is its numeric id as text.

type TdField = 'title' | 'alt' | 'caption' | 'description';
const TD_FIELDS: TdField[] = ['title', 'alt', 'caption', 'description'];
const REFUSED_FINAL = ['collage', 'screenshot', 'graphic', 'import_failed'];
const RECHECK_DAYS = 3;
const MAX_ATTEMPTS = 5;

type SyncState = {
  cursor: string | null;
  polled: boolean;
  stuck: { cursor: string | null; attempts: number } | null;
  resync: { id: string | null; status: string; differences: number; direction: string; expires_at?: string } | null;
  settings: any;
  lastPull: number;
};

const EMPTY: SyncState = { cursor: null, polled: false, stuck: null, resync: null, settings: null, lastPull: 0 };

const files = () => st().db.query('plugin::upload.file');
const media = () => st().db.query(UID.media);
const edits = () => st().db.query(UID.mediaEdit);
const deletions = () => st().db.query(UID.mediaDeletion);
const upload = () => st().plugin('upload').service('upload');

const readState = () => getState<SyncState>('media-state', { ...EMPTY });
const writeState = (s: SyncState) => setState('media-state', s);

// The mapping of Tribune Desk fields to Strapi file attributes (settings: alt, caption,
// title); `description` has no attribute in Strapi's media library.
function fieldMap(s: Settings): Partial<Record<TdField, string>> {
  const out: Partial<Record<TdField, string>> = {};
  if (s.mediaFields.alt) out.alt = s.mediaFields.alt;
  if (s.mediaFields.caption) out.caption = s.mediaFields.caption;
  if (s.mediaFields.title) out.title = s.mediaFields.title;
  return out;
}

const isImage = (file: any) => typeof file?.mime === 'string' && file.mime.startsWith('image/');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// The sha256 of the bytes Strapi stored (it may re-encode an upload).
async function storedSha(file: any): Promise<string | null> {
  try {
    if (file.url && !/^https?:\/\//.test(file.url)) {
      const local = path.join(st().dirs.static.public, file.url);
      return sha256(await readFile(local));
    }
    const res = await fetch(await absoluteFileUrl(file), { signal: AbortSignal.timeout(30_000) });
    return res.ok ? sha256(Buffer.from(await res.arrayBuffer())) : null;
  } catch {
    return null;
  }
}

// --- Watching editors' changes -----------------------------------------------------------

export function registerMediaHooks(strapi: any) {
  const previous = new Map<number, any>();
  strapi.db.lifecycles.subscribe({
    models: ['plugin::upload.file'],
    async beforeUpdate(event: any) {
      if (isInternal()) return;
      const id = event.params?.where?.id;
      if (id) previous.set(Number(id), await files().findOne({ where: { id } }));
    },
    async afterUpdate(event: any) {
      const id = Number(event.result?.id);
      const before = previous.get(id);
      previous.delete(id);
      if (isInternal() || !before) return;
      const s = await getSettings();
      if (!s.mediaEnabled) return;
      for (const [field, attr] of Object.entries(fieldMap(s)) as [TdField, string][]) {
        if ((before[attr] ?? '') !== (event.result[attr] ?? '')) await queueEdit(id, field);
      }
    },
    async afterCreate(event: any) {
      if (isInternal()) return;
      const s = await getSettings();
      if (!s.mediaEnabled || !isImage(event.result)) return;
      // Only files added after level 4 was turned on are sent as new (guide 4, Sending new files).
      await media().create({
        data: { file_id: event.result.id, from_td: false, send_state: 'new', versions: {}, set_aside: {}, deleted_in_td: false, created_at: new Date() },
      }).catch(() => undefined);
    },
    async beforeDelete(event: any) {
      if (isInternal()) return;
      const id = event.params?.where?.id;
      if (!id) return;
      const rec = await media().findOne({ where: { file_id: id } });
      if (!rec) return;
      if (rec.asset_id || rec.send_state === 'sent' || rec.from_td) {
        await deletions().create({ data: { cms_media_id: String(id), deleted_at: new Date() } }).catch(() => undefined);
      }
      await media().delete({ where: { id: rec.id } });
      await edits().deleteMany({ where: { file_id: id } });
    },
  });
}

async function queueEdit(fileId: number, field: TdField) {
  const row = await edits().findOne({ where: { file_id: fileId, field } });
  if (row) await edits().update({ where: { id: row.id }, data: { changed_at: new Date() } });
  else await edits().create({ data: { file_id: fileId, field, changed_at: new Date() } }).catch(() => undefined);
}

// --- The sync cycle (guide 4, The sync cycle) --------------------------------------------

async function readSettings(state: SyncState) {
  const res = await call('GET', '/v3/cms/settings');
  if (res.status === 200) state.settings = res.json;
}

async function setLocal(fileId: number, attr: string, value: string) {
  await internal.run({ reason: 'media-feed' }, () => upload().updateFileInfo(fileId, { [attr]: value }));
}

async function download(url: string): Promise<Buffer> {
  // A signed link to storage: a plain GET, no token (guide 4, Taking files from Tribune Desk).
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error('empty file');
  if (bytes.length > 25 * 1024 * 1024) throw new Error('over 25 MB');
  return bytes;
}

async function addFromBytes(bytes: Buffer, name: string, mime: string, info: Record<string, string>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tribunedesk-'));
  try {
    const filepath = path.join(dir, name);
    await writeFile(filepath, bytes);
    const [file] = await internal.run({ reason: 'media-feed' }, () =>
      upload().upload({ data: { fileInfo: info }, files: { filepath, originalFilename: name, mimetype: mime, size: bytes.length } })
    );
    return file;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function textsFor(s: Settings, change: any) {
  const map = fieldMap(s);
  const info: Record<string, string> = {};
  const versions: Record<string, number> = {};
  for (const f of change.fields || []) {
    const attr = map[f.field as TdField];
    if (attr) info[attr] = plainText(f.value);
    if (typeof f.version === 'number') versions[f.field] = f.version;
  }
  return { info, versions };
}

async function applyNewAsset(s: Settings, change: any): Promise<boolean> {
  if (await media().findOne({ where: { asset_id: change.asset_id } })) return true;
  let file: any = null;
  let rec: any = null;
  // A file we already hold (from an article delivery) and that is not paired yet.
  if (change.sha256) {
    rec = await media().findOne({ where: { sha256: change.sha256, asset_id: { $null: true } } });
    file = rec && (await files().findOne({ where: { id: rec.file_id } }));
  }
  const { info, versions } = textsFor(s, change);
  if (!file) {
    let bytes: Buffer;
    try {
      bytes = await download(change.file_url);
    } catch (error) {
      await log('media', `New file ${change.asset_id} not downloaded: ${(error as Error).message}`, { level: 'warn' });
      return false;
    }
    if (change.sha256 && sha256(bytes) !== change.sha256) {
      await log('media', `New file ${change.asset_id}: the checksum does not match.`, { level: 'warn' });
      return false;
    }
    const ext = (change.mime_type || 'image/jpeg').split('/')[1] || 'jpg';
    const name = change.filename || `${change.asset_id}.${ext}`;
    file = await addFromBytes(bytes, name, change.mime_type || 'image/jpeg', info);
    const stored = await storedSha(file);
    rec = await media().create({
      data: { file_id: file.id, asset_id: null, sha256: stored, from_td: true, versions, set_aside: {}, deleted_in_td: false, created_at: new Date() },
    });
  }
  const reencoded = Boolean(change.sha256 && rec.sha256 && rec.sha256 !== change.sha256);
  const res = await call('POST', `/v3/cms/media/${change.asset_id}/link`, {
    cms_media_id: String(file.id),
    file_url: await absoluteFileUrl(file),
    reencoded,
  });
  if (res.status === 200) {
    await media().update({ where: { id: rec.id }, data: { asset_id: change.asset_id, versions: { ...(rec.versions || {}), ...versions } } });
    await log('media', `Took file ${change.asset_id} from Tribune Desk as #${file.id}.`);
    return true;
  }
  if (isRetryable(res.status)) return false;
  // 404, 409, 422 do not clear by repeating: the file stays usable here, unpaired.
  await log('media', `Linking ${change.asset_id} answered HTTP ${res.status} (${res.json?.code || ''}).`, { level: 'warn' });
  return true;
}

async function applyFields(s: Settings, change: any, keepNonEmpty: boolean) {
  const fileId = Number(change.cms_media_id);
  const rec = Number.isFinite(fileId) ? await media().findOne({ where: { file_id: fileId } }) : null;
  const file = rec && (await files().findOne({ where: { id: fileId } }));
  if (!rec || !file) return; // A file we do not hold: ignore (guide 4, What arrives).
  const map = fieldMap(s);
  const versions = { ...(rec.versions || {}) };
  const setAside = { ...(rec.set_aside || {}) };
  for (const f of change.fields || []) {
    const attr = map[f.field as TdField];
    const held = versions[f.field];
    if (typeof held === 'number' && f.version < held) continue;
    // Edited here and not sent yet: neither apply nor take the version.
    if (await edits().findOne({ where: { file_id: fileId, field: f.field } })) {
      setAside[f.field] = f.value;
      continue;
    }
    versions[f.field] = f.version;
    if (!attr) continue;
    const local = String(file[attr] ?? '');
    if (keepNonEmpty && local.trim()) continue;
    if (local !== f.value) await setLocal(fileId, attr, f.value);
  }
  await media().update({ where: { id: rec.id }, data: { versions, set_aside: setAside } });
}

async function applyChange(s: Settings, state: SyncState, change: any): Promise<boolean> {
  switch (change.kind) {
    case 'new_asset':
      return applyNewAsset(s, change);
    case 'fields':
      await applyFields(s, change, Boolean(state.settings?.options?.keep_nonempty_td_to_cms));
      return true;
    case 'settings':
      await readSettings(state);
      // A refusal by the settings is not remembered: send those files again.
      await media().updateMany({ where: { send_state: 'rejected' }, data: { send_state: 'new' } });
      return true;
    case 'deleted':
    case 'restored': {
      const fileId = Number(change.cms_media_id);
      const rec = Number.isFinite(fileId) ? await media().findOne({ where: { file_id: fileId } }) : null;
      if (rec) await media().update({ where: { id: rec.id }, data: { deleted_in_td: change.kind === 'deleted' } });
      return true;
    }
    default:
      return true; // Kinds we do not know are skipped.
  }
}

async function pull(s: Settings, state: SyncState): Promise<'ok' | 'stopped' | 'expired' | 'disabled'> {
  for (;;) {
    const query = state.polled && state.cursor ? `?cursor=${encodeURIComponent(state.cursor)}&limit=100` : '?limit=100';
    const res = await call('GET', `/v3/cms/changes${query}`);
    if (res.status === 410) return 'expired';
    if (res.status === 409) return 'disabled';
    if (res.status !== 200) {
      await log('media', `GET /changes answered HTTP ${res.status}.`, { level: 'warn' });
      return 'stopped';
    }
    if (!state.polled) {
      state.polled = true;
      if (!state.settings) await readSettings(state);
    }
    const changes: any[] = res.json?.changes || [];
    let last = state.cursor;
    for (const change of changes) {
      const done = await applyChange(s, state, change);
      if (!done) {
        // Stop here and keep the cursor before it; give up after a few attempts
        // (guide 4, A change you cannot apply).
        const attempts = state.stuck && state.stuck.cursor === change.cursor ? state.stuck.attempts + 1 : 1;
        if (attempts < MAX_ATTEMPTS) {
          state.stuck = { cursor: change.cursor, attempts };
          state.cursor = last;
          return 'stopped';
        }
        await log('media', `Moved past a change that failed ${attempts} times.`, { level: 'warn' });
      }
      state.stuck = null;
      last = change.cursor;
      state.cursor = last;
      await writeState(state);
    }
    state.cursor = res.json?.next_cursor ?? state.cursor;
    await writeState(state);
    if (!res.json?.has_more) return 'ok';
  }
}

// --- Pushing our changes -------------------------------------------------------------

async function pushNewFiles(s: Settings) {
  const since = Date.now() - RECHECK_DAYS * 86_400_000;
  const rows = await media().findMany({
    where: {
      from_td: false,
      $or: [{ send_state: 'new' }, { send_state: 'sent', asset_id: { $null: true }, first_sent_at: { $gte: new Date(since) } }],
    },
    limit: 100,
  });
  if (!rows.length) return;
  const items: any[] = [];
  const byId = new Map<string, any>();
  for (const rec of rows) {
    const file = await files().findOne({ where: { id: rec.file_id } });
    if (!file) continue;
    const map = fieldMap(s);
    const fields = (Object.entries(map) as [TdField, string][])
      .filter(([, attr]) => String(file[attr] ?? '').trim())
      .map(([field, attr]) => ({ field, value: plainText(file[attr]).slice(0, 5000), changed_at: new Date(file.updatedAt).toISOString() }));
    items.push({
      cms_media_id: String(file.id),
      file_url: await absoluteFileUrl(file),
      width: file.width ?? null,
      height: file.height ?? null,
      mime_type: file.mime,
      created_at: new Date(file.createdAt).toISOString(),
      ...(fields.length ? { fields } : {}),
    });
    byId.set(String(file.id), rec);
  }
  if (!items.length) return;
  const res = await call('POST', '/v3/cms/media', { items });
  if (res.status !== 200) {
    await log('media', `POST /media answered HTTP ${res.status}.`, { level: 'warn' });
    return;
  }
  for (const r of res.json?.results || []) {
    const rec = byId.get(r.id);
    if (!rec) continue;
    const data: any = { first_sent_at: rec.first_sent_at || new Date() };
    if (r.asset_id) data.asset_id = r.asset_id;
    if (r.status === 'rejected') {
      data.send_state = REFUSED_FINAL.includes(r.reason) ? 'refused' : 'rejected';
      data.send_reason = r.reason || null;
    } else {
      data.send_state = 'sent';
    }
    await media().update({ where: { id: rec.id }, data });
  }
}

async function pushEdits(s: Settings) {
  const map = fieldMap(s);
  const queued = await edits().findMany({ orderBy: { id: 'asc' }, limit: 500 });
  const byFile = new Map<number, any[]>();
  for (const e of queued) byFile.set(e.file_id, [...(byFile.get(e.file_id) || []), e]);
  const items: any[] = [];
  const recs = new Map<string, any>();
  for (const [fileId, list] of byFile) {
    const rec = await media().findOne({ where: { file_id: fileId } });
    const file = await files().findOne({ where: { id: fileId } });
    if (!file || !rec) {
      await edits().deleteMany({ where: { file_id: fileId } });
      continue;
    }
    if (!rec.asset_id) continue; // not paired yet: kept for later
    const fields = list
      .filter((e) => map[e.field as TdField])
      .map((e) => ({
        field: e.field,
        value: plainText(file[map[e.field as TdField]!] ?? '').slice(0, 5000),
        base_version: rec.versions?.[e.field] ?? 1,
        changed_at: new Date(e.changed_at).toISOString(),
      }));
    if (!fields.length) continue;
    items.push({ cms_media_id: String(fileId), fields });
    recs.set(String(fileId), rec);
    if (items.length >= 100) break;
  }
  if (!items.length) return;
  const res = await call('POST', '/v3/cms/media/fields', { items });
  if (res.status !== 200) {
    await log('media', `POST /media/fields answered HTTP ${res.status}.`, { level: 'warn' });
    return;
  }
  if (res.json?.held_batch_id) {
    await log('media', `Tribune Desk held a batch of field changes (${res.json.held_batch_id}); an operator decides it.`, { level: 'warn' });
  }
  for (const r of res.json?.results || []) {
    const rec = recs.get(r.id);
    if (!rec) continue;
    if (r.status === 'unknown') continue; // keep and send again later
    const versions = { ...(rec.versions || {}) };
    const setAside = { ...(rec.set_aside || {}) };
    for (const f of r.fields || []) {
      if (['ok', 'unchanged', 'conflict'].includes(f.status) && typeof f.version === 'number') versions[f.field] = f.version;
      if (f.status === 'conflict' && typeof f.winning_value === 'string' && map[f.field as TdField]) {
        await setLocal(rec.file_id, map[f.field as TdField]!, f.winning_value);
      }
      delete setAside[f.field];
      await edits().deleteMany({ where: { file_id: rec.file_id, field: f.field } });
    }
    await media().update({ where: { id: rec.id }, data: { versions, set_aside: setAside } });
  }
}

async function pushDeletions() {
  const rows = await deletions().findMany({ orderBy: { id: 'asc' }, limit: 100 });
  if (!rows.length) return;
  const res = await call('POST', '/v3/cms/media/deletions', {
    items: rows.map((r: any) => ({ cms_media_id: r.cms_media_id, deleted_at: new Date(r.deleted_at).toISOString() })),
  });
  if (res.status !== 200) return;
  const keepUntil = Date.now() - RECHECK_DAYS * 86_400_000;
  for (const r of res.json?.results || []) {
    const row = rows.find((x: any) => x.cms_media_id === r.id);
    if (!row) continue;
    if (r.status !== 'unknown' || new Date(row.deleted_at).getTime() < keepUntil) {
      await deletions().delete({ where: { id: row.id } });
    }
  }
}

// --- Historical import (guide 4, Historical import) ----------------------------------------

async function answerBackfill(s: Settings) {
  const res = await call('GET', '/v3/cms/backfill/requests');
  if (res.status !== 200) return;
  for (const req of res.json?.items || []) {
    const f = req.filters || {};
    const where: any = { mime: { $startsWith: 'image/' } };
    if (f.date_from) where.createdAt = { ...(where.createdAt || {}), $gte: new Date(f.date_from) };
    if (f.date_to) where.createdAt = { ...(where.createdAt || {}), $lte: new Date(f.date_to) };
    if (Array.isArray(f.mime_types) && f.mime_types.length) where.mime = { $in: f.mime_types };
    if (f.min_width) where.width = { $gte: f.min_width };
    const candidates = await files().findMany({ where, orderBy: { createdAt: 'desc' }, limit: 5000 });
    const own = [] as any[];
    for (const file of candidates) {
      const rec = await media().findOne({ where: { file_id: file.id } });
      if (rec?.from_td || rec?.asset_id) continue;
      own.push({
        cms_media_id: String(file.id),
        file_url: await absoluteFileUrl(file),
        width: file.width ?? null,
        height: file.height ?? null,
        mime_type: file.mime,
        created_at: new Date(file.createdAt).toISOString(),
        ...(file.caption ? { caption: plainText(file.caption) } : {}),
      });
    }
    const pages = own.length ? Array.from({ length: Math.ceil(own.length / 1000) }, (_, i) => own.slice(i * 1000, i * 1000 + 1000)) : [[]];
    for (const [i, items] of pages.entries()) {
      const page = await call('POST', `/v3/cms/backfill/requests/${req.id}/pages`, { items, is_last: i === pages.length - 1 }, 60_000);
      if (page.status === 409) break; // closed or paused: the end of this request
      if (page.status !== 200) {
        await log('media', `Historical import page answered HTTP ${page.status}.`, { level: 'warn' });
        break;
      }
    }
    await log('media', `Answered historical import request ${req.id} with ${own.length} file(s).`);
  }
}

// --- Resync after an expired cursor (guide 4, Cursors and expiry) ------------------------

async function currentValues(s: Settings) {
  const map = fieldMap(s);
  const items: any[] = [];
  for (const rec of await media().findMany({ where: { asset_id: { $notNull: true } } })) {
    const file = await files().findOne({ where: { id: rec.file_id } });
    if (!file) continue;
    const fields = (Object.entries(map) as [TdField, string][]).map(([field, attr]) => ({ field, value: plainText(file[attr] ?? '') }));
    items.push({ cms_media_id: String(file.id), fields });
  }
  return items;
}

export async function startResync(direction: 'td_to_cms' | 'cms_to_td' = 'td_to_cms') {
  const s = await getSettings();
  const state = await readState();
  let items = await currentValues(s);
  if (direction === 'cms_to_td') {
    // Leave out empty fields, or they would clear Tribune Desk's.
    items = items.map((i) => ({ ...i, fields: i.fields.filter((f: any) => f.value.trim()) })).filter((i) => i.fields.length);
  }
  const pages = items.length ? Array.from({ length: Math.ceil(items.length / 100) }, (_, i) => items.slice(i * 100, i * 100 + 100)) : [[]];
  let resyncId: string | null = null;
  let last: any = null;
  for (const [i, page] of pages.entries()) {
    const res = await call('POST', '/v3/cms/resync', { direction, items: page, is_last: i === pages.length - 1, ...(resyncId ? { resync_id: resyncId } : {}) });
    if (res.status !== 200) {
      await log('media', `Resync preview answered HTTP ${res.status}.`, { level: 'warn' });
      return { ok: false, status: res.status };
    }
    resyncId = res.json.resync_id;
    last = res.json;
  }
  state.resync = { id: resyncId, status: last?.status || 'ready', differences: last?.differences ?? 0, direction, expires_at: last?.expires_at };
  await writeState(state);
  await log('media', `Resync preview ${direction} ready: ${state.resync.differences} difference(s); an operator confirms it.`, { level: 'warn' });
  return { ok: true, resync: state.resync };
}

export async function confirmResync() {
  const state = await readState();
  if (!state.resync?.id) return { ok: false, message: 'No resync preview is open.' };
  const res = await call('POST', '/v3/cms/resync', { resync_id: state.resync.id, confirm: true });
  if (res.status !== 200) {
    if (res.status === 409) {
      state.resync = null;
      await writeState(state);
    }
    return { ok: false, status: res.status, code: res.json?.code };
  }
  state.cursor = res.json.cursor;
  state.polled = true;
  state.resync = null;
  await writeState(state);
  await log('media', `Resync confirmed (${res.json.status}); the sync resumes from its cursor.`);
  return { ok: true, status: res.json.status, held_batch_id: res.json.held_batch_id ?? null };
}

export async function resyncState() {
  return { resync: (await readState()).resync };
}

export async function listHeld() {
  const res = await call('GET', '/v3/cms/held');
  return res.status === 200 ? res.json : { items: [], error: res.status };
}

// The operator's decision; the sync itself never decides a held batch.
export async function decideHeld(heldId: string, decision: 'send' | 'discard') {
  if (!heldId || !['send', 'discard'].includes(decision)) return { ok: false, message: 'held_id and decision are required.' };
  const res = await call('POST', `/v3/cms/held/${encodeURIComponent(heldId)}/decision`, { decision });
  await log('media', `Held batch ${heldId}: ${decision} (HTTP ${res.status}).`);
  return { ok: res.status === 200, status: res.status, body: res.json };
}

// --- One whole cycle ---------------------------------------------------------------------

export async function syncCycle(opts: { pull?: boolean } = {}) {
  const s = await getSettings();
  if (!s.mediaEnabled) return { ok: false, message: 'The media library sync is off in the settings.' };
  const result = await withLock('media-sync', 0, 10 * 60_000, async () => {
    const state = await readState();
    const out: Record<string, unknown> = {};
    if (opts.pull !== false && !state.resync) {
      const pulled = await pull(s, state);
      state.lastPull = Date.now();
      await writeState(state);
      out.pull = pulled;
      if (pulled === 'expired') {
        // Send the unsent edits first, then a td_to_cms preview for a person to confirm.
        await pushEdits(s);
        await startResync('td_to_cms');
        return { ...out, resync: 'preview started' };
      }
      if (pulled === 'disabled') return out;
    }
    await pushNewFiles(s);
    await pushEdits(s);
    await pushDeletions();
    if (opts.pull !== false) await answerBackfill(s);
    return out;
  });
  return result.ok ? result.value : { ok: false, message: 'Another sync is running.' };
}

// --- Developer commands for tdkit check --levels 4 -----------------------------------------

export async function inspect(cmsMediaId: string) {
  const s = await getSettings();
  const fileId = Number(cmsMediaId);
  const file = Number.isFinite(fileId) ? await files().findOne({ where: { id: fileId } }) : null;
  if (!file) return null;
  const rec = await media().findOne({ where: { file_id: fileId } });
  const fields: Record<string, string> = {};
  for (const [field, attr] of Object.entries(fieldMap(s))) fields[field] = String(file[attr!] ?? '');
  return {
    cms_media_id: String(file.id),
    asset_id: rec?.asset_id ?? null,
    sha256: rec?.sha256 || (await storedSha(file)),
    fields,
    deleted_in_td: Boolean(rec?.deleted_in_td),
  };
}

export async function addFile(filePath: string) {
  const bytes = await readFile(filePath);
  const name = path.basename(filePath);
  const ext = path.extname(name).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const info = await stat(filePath);
  const [file] = await upload().upload({
    data: { fileInfo: { name } },
    files: { filepath: filePath, originalFilename: name, mimetype: mime, size: info.size },
  });
  const rec = await media().findOne({ where: { file_id: file.id } });
  if (rec && !rec.sha256) await media().update({ where: { id: rec.id }, data: { sha256: await storedSha(file) } });
  return { cms_media_id: String(file.id) };
}

export async function editField(cmsMediaId: string, field: string, value: string) {
  const s = await getSettings();
  const attr = fieldMap(s)[field as TdField];
  if (!attr) throw new Error(`The field ${field} is not mapped.`);
  await upload().updateFileInfo(Number(cmsMediaId), { [attr]: value });
  return { ok: true };
}

export async function deleteFile(cmsMediaId: string) {
  const file = await files().findOne({ where: { id: Number(cmsMediaId) } });
  if (!file) return { ok: true };
  await upload().remove(file);
  return { ok: true };
}

export async function reset() {
  await setState('media-state', { ...EMPTY });
  await media().deleteMany({ where: {} });
  await edits().deleteMany({ where: {} });
  await deletions().deleteMany({ where: {} });
  return { ok: true };
}

export const TD_FIELD_NAMES = TD_FIELDS;
