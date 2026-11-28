import { registerJob } from './jobs';
import { fullRun } from './taxonomy';
import { syncCycle } from './media';
import { getState } from './settings';
import type { Settings } from './settings';

registerJob('taxonomy-full', async () => {
  const r = await fullRun();
  return r.ok ? { done: true } : { retryInSeconds: 3600, error: r.message };
});

// Level 4 from the server's scheduler: pull every 5 minutes, send our own edits every
// minute (guide/4-media-library.md, The sync cycle, step 6).
export async function mediaTick(s: Settings) {
  if (!s.mediaEnabled) return;
  const state = await getState<{ lastPull?: number }>('media-state', {});
  const pull = Date.now() - (state.lastPull || 0) >= 5 * 60_000;
  await syncCycle({ pull });
}
