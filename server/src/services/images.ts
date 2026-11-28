import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { st, internal } from '../strapi';
import { UID } from '../models';
import { call } from './api';
import { getSettings, getState, setState } from './settings';
import { log } from './log';

// Images of deliveries (guide/1-article-delivery.md, "Where images come from";
// guide/complete-integration.md, "Images in detail").

const MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

type HostsState = { hosts: string[]; readAt: number; triedAt: number };

// `image_hosts` from GET /v3/cms/status, read once an hour; after a failed read the last
// list stays and the next try is in an hour (complete-integration.md, Background jobs).
export async function refreshImageHosts(force = false): Promise<string[]> {
  const state = await getState<HostsState>('image-hosts', { hosts: [], readAt: 0, triedAt: 0 });
  if (!force && Date.now() - state.triedAt < 3600_000 && state.hosts.length) return state.hosts;
  state.triedAt = Date.now();
  try {
    const res = await call('GET', '/v3/cms/status', undefined, 5000);
    const hosts = res.json?.image_hosts;
    if (res.status === 200 && Array.isArray(hosts) && hosts.length) {
      state.hosts = hosts.map((h: string) => h.toLowerCase());
      state.readAt = Date.now();
    } else {
      await log('delivery', `Could not read image_hosts (HTTP ${res.status}).`, { level: 'warn' });
    }
  } catch (error) {
    await log('delivery', `Could not read image_hosts: ${(error as Error).message}`, { level: 'warn' });
  }
  await setState('image-hosts', state);
  return state.hosts;
}

export async function imageHosts(): Promise<string[]> {
  const state = await getState<HostsState>('image-hosts', { hosts: [], readAt: 0, triedAt: 0 });
  if (state.hosts.length) return state.hosts;
  return refreshImageHosts(true);
}

export function hostAllowed(url: string, hosts: string[]): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export type DeliveryImage = {
  url: string;
  asset_id?: string | null;
  cms_attachment_id?: string | number | null;
  cms_media_id?: string | null;
  filename?: string | null;
  title?: string | null;
  alt?: string | null;
  caption?: string | null;
  description?: string | null;
};

const fileQuery = () => st().db.query('plugin::upload.file');
const mediaQuery = () => st().db.query(UID.media);

export const absoluteFileUrl = async (file: any): Promise<string> => {
  if (!file?.url) return '';
  if (/^https?:\/\//.test(file.url)) return file.url;
  const s = await getSettings();
  return `${s.mediaBaseUrl || s.adminUrl}${file.url}`;
};

// "Find before you download", in the guide's order.
export async function findExisting(image: DeliveryImage, hint?: string | number | null) {
  const asset = image.asset_id || null;
  if (hint !== undefined && hint !== null && /^\d+$/.test(String(hint))) {
    const file = await fileQuery().findOne({ where: { id: Number(hint) } });
    if (file) {
      const rec = await mediaQuery().findOne({ where: { file_id: file.id } });
      const sameAsset = rec?.asset_id && asset && rec.asset_id === asset;
      const noAssetSameUrl =
        !rec?.asset_id && (rec?.source_url === image.url || (await absoluteFileUrl(file)) === image.url);
      const sentByUs = rec && !rec.from_td && rec.send_state;
      if (sameAsset || noAssetSameUrl || sentByUs) return file;
    }
  }
  if (asset) {
    const rec = await mediaQuery().findOne({ where: { asset_id: asset } });
    const file = rec && (await fileQuery().findOne({ where: { id: rec.file_id } }));
    if (file) return file;
  }
  const bySource = await mediaQuery().findOne({ where: { source_url: image.url } });
  const file = bySource && (await fileQuery().findOne({ where: { id: bySource.file_id } }));
  if (file) return file;
  const s = await getSettings();
  const base = s.mediaBaseUrl || s.adminUrl;
  if (base && image.url.startsWith(base)) {
    const own = await fileQuery().findOne({ where: { url: image.url.slice(base.length) } });
    if (own) return own;
  }
  return fileQuery().findOne({ where: { url: image.url } });
}

const slug = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'image';

function fileNameOf(image: DeliveryImage, mime: string, fallbackTitle: string): string {
  const ext = IMAGE_TYPES[mime] || 'jpg';
  const base = image.filename ? image.filename.replace(/\.[a-z0-9]+$/i, '') : fallbackTitle;
  return `${slug(base)}.${ext}`;
}

export type DownloadResult = { ok: boolean; file?: any; reason?: 'host' | 'failed'; message?: string };

// Downloads within `timeoutMs` and puts the file into the media library, marked as coming
// from Tribune Desk so level 4 does not send it back as a new file.
export async function download(
  image: DeliveryImage,
  hosts: string[],
  timeoutMs: number,
  fallbackTitle: string
): Promise<DownloadResult> {
  if (!hostAllowed(image.url, hosts)) {
    return { ok: false, reason: 'host', message: `image host not allowed: ${safeHost(image.url)}` };
  }
  let dir: string | null = null;
  try {
    const res = await fetch(image.url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, reason: 'failed', message: `image download HTTP ${res.status}` };
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mime.startsWith('image/')) return { ok: false, reason: 'failed', message: `not an image (${mime})` };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_BYTES) {
      return { ok: false, reason: 'failed', message: 'image empty or over 25 MB' };
    }
    dir = await mkdtemp(path.join(tmpdir(), 'tribunedesk-'));
    const name = fileNameOf(image, mime, fallbackTitle);
    const filepath = path.join(dir, name);
    await writeFile(filepath, bytes);
    const [file] = await internal.run({ reason: 'delivery' }, () =>
      st()
        .plugin('upload')
        .service('upload')
        .upload({
          data: {
            fileInfo: {
              name: image.title || name,
              alternativeText: image.alt || '',
              caption: image.caption || '',
            },
          },
          files: { filepath, originalFilename: name, mimetype: mime, size: bytes.length },
        })
    );
    await mediaQuery().create({
      data: {
        file_id: file.id,
        asset_id: image.asset_id || null,
        source_url: image.url,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        from_td: true,
        versions: {},
        set_aside: {},
        deleted_in_td: false,
        created_at: new Date(),
      },
    });
    return { ok: true, file };
  } catch (error) {
    const cause = (error as any)?.cause;
    const detail = cause?.code || cause?.message || '';
    return { ok: false, reason: 'failed', message: `image download failed: ${(error as Error).message}${detail ? ` (${detail})` : ''}` };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const safeHost = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid address';
  }
};

// Records the asset id on a file we found (guide: "Record the asset_id on the file you
// found or downloaded").
export async function recordAsset(fileId: number, image: DeliveryImage) {
  const rec = await mediaQuery().findOne({ where: { file_id: fileId } });
  if (!rec) {
    await mediaQuery().create({
      data: { file_id: fileId, asset_id: image.asset_id || null, source_url: image.url, from_td: false, versions: {}, set_aside: {}, deleted_in_td: false, created_at: new Date() },
    });
  } else if (image.asset_id && !rec.asset_id) {
    await mediaQuery().update({ where: { id: rec.id }, data: { asset_id: image.asset_id } });
  }
}
