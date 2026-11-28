import { st } from '../strapi';
import { UID } from '../models';

// A short log of what the integration did, shown on the settings screen. Media events are
// kept apart so they do not push the deliveries out (guide/complete-integration.md,
// "Settings and operation"). Never log a secret or a token.

const KEEP = 60;

export type Channel = 'delivery' | 'media';

export async function log(
  channel: Channel,
  message: string,
  opts: { level?: 'info' | 'warn' | 'error'; articleId?: string } = {}
): Promise<void> {
  const level = opts.level || 'info';
  try {
    const q = st().db.query(UID.log);
    await q.create({
      data: {
        channel,
        level,
        article_id: opts.articleId || null,
        message: message.slice(0, 2000),
        created_at: new Date(),
      },
    });
    const old = await q.findMany({
      where: { channel },
      orderBy: { id: 'desc' },
      offset: KEEP,
      limit: 500,
      select: ['id'],
    });
    if (old.length) await q.deleteMany({ where: { id: { $in: old.map((r: any) => r.id) } } });
  } catch (error) {
    st().log.warn(`[tribunedesk] could not write the log: ${(error as Error).message}`);
  }
  const line = `[tribunedesk] ${opts.articleId ? `${opts.articleId}: ` : ''}${message}`;
  if (level === 'error') st().log.error(line);
  else if (level === 'warn') st().log.warn(line);
  else st().log.debug(line);
}

export async function recent(channel: Channel, limit = 40) {
  return st().db.query(UID.log).findMany({ where: { channel }, orderBy: { id: 'desc' }, limit });
}
