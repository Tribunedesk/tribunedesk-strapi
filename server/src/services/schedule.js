"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mediaTick = mediaTick;
const jobs_1 = require("./jobs");
const taxonomy_1 = require("./taxonomy");
const media_1 = require("./media");
const settings_1 = require("./settings");
(0, jobs_1.registerJob)('taxonomy-full', async () => {
    const r = await (0, taxonomy_1.fullRun)();
    return r.ok ? { done: true } : { retryInSeconds: 3600, error: r.message };
});
// Level 4 from the server's scheduler: pull every 5 minutes, send our own edits every
// minute (guide/4-media-library.md, The sync cycle, step 6).
async function mediaTick(s) {
    if (!s.mediaEnabled)
        return;
    const state = await (0, settings_1.getState)('media-state', {});
    const pull = Date.now() - (state.lastPull || 0) >= 5 * 60000;
    await (0, media_1.syncCycle)({ pull });
}
