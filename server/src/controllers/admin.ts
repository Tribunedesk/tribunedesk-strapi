import { getSettings, saveSettings, mask, fromEnv, getState, type Settings } from '../services/settings';
import { checkApiBase } from '../services/api';
import { recent } from '../services/log';
import { refreshImageHosts } from '../services/images';
import { enqueue } from '../services/jobs';
import { backfill } from '../services/linkback';
import { fullRun } from '../services/taxonomy';
import { forgetTargets } from '../services/hooks';
import { UID } from '../models';
import * as media from '../services/media';

const KEYS: (keyof Settings)[] = [
  'webhookSecret', 'cmsToken', 'apiBase', 'siteUrl', 'adminUrl', 'permalinkPattern', 'contentType',
  'fields', 'termNameField', 'authorNameField', 'authorEmailField', 'defaultAuthor', 'peopleMap',
  'publishImmediately', 'ignorePublicationMode', 'teaserAsExcerpt', 'mediaEnabled', 'mediaFields', 'mediaBaseUrl',
];

const pick = (body: any): Partial<Settings> => {
  const out: any = {};
  for (const k of KEYS) if (body?.[k] !== undefined) out[k] = body[k];
  return out;
};

export default {
  async getSettings(ctx: any) {
    const s = await getSettings();
    const prefix = strapi.config.get('api.rest.prefix', '/api') as string;
    ctx.body = {
      settings: { ...s, webhookSecret: mask(s.webhookSecret), cmsToken: mask(s.cmsToken) },
      fromEnv: {
        webhookSecret: fromEnv('webhookSecret'),
        cmsToken: fromEnv('cmsToken'),
        apiBase: fromEnv('apiBase'),
        siteUrl: fromEnv('siteUrl'),
        adminUrl: fromEnv('adminUrl'),
        mediaBaseUrl: fromEnv('mediaBaseUrl'),
      },
      webhookUrl: `${s.adminUrl}${prefix}/tribunedesk/webhook`,
      contentTypes: Object.values(strapi.contentTypes as any)
        .filter((ct: any) => ct.uid.startsWith('api::') && ct.kind === 'collectionType')
        .map((ct: any) => ({ uid: ct.uid, name: ct.info?.displayName || ct.uid, attributes: Object.keys(ct.attributes) })),
      imageHosts: (await getState<any>('image-hosts', { hosts: [] })).hosts || [],
      people: await strapi.db.query(UID.person as any).findMany({ orderBy: { last_seen: 'desc' }, limit: 100 }),
    };
  },

  async putSettings(ctx: any) {
    const input = pick(ctx.request.body);
    if (input.apiBase) {
      const problem = checkApiBase(input.apiBase);
      if (problem) return ctx.badRequest(problem);
    }
    if (input.contentType && !strapi.contentType(input.contentType as any)) return ctx.badRequest('Unknown content type.');
    const before = await getSettings();
    await saveSettings(input);
    forgetTargets();
    const after = await getSettings();
    // A new token: read the image hosts and send the categories at once
    // (guide/complete-integration.md, Background jobs).
    if (after.cmsToken && after.cmsToken !== before.cmsToken) {
      await refreshImageHosts(true).catch(() => undefined);
      await enqueue('taxonomy-full', {}, { uniqueKey: 'taxonomy-full' });
    }
    ctx.body = { ok: true };
  },

  async log(ctx: any) {
    ctx.body = { delivery: await recent('delivery'), media: await recent('media') };
  },

  async action(ctx: any) {
    const name = ctx.params.name;
    const body = ctx.request.body || {};
    if (name === 'backfill') ctx.body = { message: await backfill() };
    else if (name === 'taxonomy') ctx.body = await fullRun();
    else if (name === 'image-hosts') ctx.body = { hosts: await refreshImageHosts(true) };
    else if (name === 'held') ctx.body = await media.listHeld();
    else if (name === 'decide') ctx.body = await media.decideHeld(body.held_id, body.decision);
    else if (name === 'resync') ctx.body = await media.resyncState();
    else if (name === 'resync-start') ctx.body = await media.startResync(body.direction);
    else if (name === 'resync-confirm') ctx.body = await media.confirmResync();
    else return ctx.notFound();
  },
};
