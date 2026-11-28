import { registerJob } from './jobs';
import { fullRun } from './taxonomy';
import type { Settings } from './settings';

registerJob('taxonomy-full', async () => {
  const r = await fullRun();
  return r.ok ? { done: true } : { retryInSeconds: 3600, error: r.message };
});

// Level 4 runs from here once it is built.
export async function mediaTick(_s: Settings) {
  return undefined;
}
