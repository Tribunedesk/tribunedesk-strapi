import type { Core } from '@strapi/strapi';
import { runDue, enqueue } from './services/jobs';
import { publishDue } from './services/hooks';
import { refreshImageHosts } from './services/images';
import { sendTermChanges } from './services/taxonomy';
import { getSettings, getState } from './services/settings';
import { mediaTick } from './services/schedule';

const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  await (strapi as any).admin?.services.permission.actionProvider.registerMany([
    { section: 'plugins', displayName: 'Manage Tribune Desk', uid: 'settings', pluginName: 'tribunedesk' },
  ]);

  // The developer commands boot Strapi too; only the server runs the background jobs.
  if (process.env.TRIBUNEDESK_CLI === '1') return;

  strapi.cron.add({
    tribunedeskMinute: {
      options: { rule: '*/1 * * * *' },
      task: async () => {
        try {
          const s = await getSettings();
          await publishDue();
          await runDue({});
          if (s.cmsToken) {
            await refreshImageHosts();
            await sendTermChanges();
            const last = await getState<number>('taxonomy-last-full', 0);
            if (Date.now() - last > 24 * 3600_000) await enqueue('taxonomy-full', {}, { uniqueKey: 'taxonomy-full' });
            await mediaTick(s);
          }
        } catch (error) {
          strapi.log.error(`[tribunedesk] background jobs: ${(error as Error).message}`);
        }
      },
    },
  });
};

export default bootstrap;
