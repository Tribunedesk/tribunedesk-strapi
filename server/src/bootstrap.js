"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const jobs_1 = require("./services/jobs");
const hooks_1 = require("./services/hooks");
const images_1 = require("./services/images");
const taxonomy_1 = require("./services/taxonomy");
const settings_1 = require("./services/settings");
const schedule_1 = require("./services/schedule");
const bootstrap = async ({ strapi }) => {
    var _a;
    await ((_a = strapi.admin) === null || _a === void 0 ? void 0 : _a.services.permission.actionProvider.registerMany([
        { section: 'plugins', displayName: 'Manage Tribune Desk', uid: 'settings', pluginName: 'tribunedesk' },
    ]));
    // The developer commands boot Strapi too; only the server runs the background jobs.
    if (process.env.TRIBUNEDESK_CLI === '1')
        return;
    strapi.cron.add({
        tribunedeskMinute: {
            options: { rule: '*/1 * * * *' },
            task: async () => {
                try {
                    const s = await (0, settings_1.getSettings)();
                    await (0, hooks_1.publishDue)();
                    await (0, jobs_1.runDue)({});
                    if (s.cmsToken) {
                        await (0, images_1.refreshImageHosts)();
                        await (0, taxonomy_1.sendTermChanges)();
                        const last = await (0, settings_1.getState)('taxonomy-last-full', 0);
                        if (Date.now() - last > 24 * 3600000)
                            await (0, jobs_1.enqueue)('taxonomy-full', {}, { uniqueKey: 'taxonomy-full' });
                        await (0, schedule_1.mediaTick)(s);
                    }
                }
                catch (error) {
                    strapi.log.error(`[tribunedesk] background jobs: ${error.message}`);
                }
            },
        },
    });
};
exports.default = bootstrap;
