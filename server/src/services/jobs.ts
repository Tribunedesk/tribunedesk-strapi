import { st } from '../strapi';
import { UID } from '../models';
import { acquire, release } from './lock';
import { log } from './log';

// The background work of guide/complete-integration.md, "Background jobs": a queue table
// written next to the change that needs the job, and one runner every minute (Strapi's
// cron, in the server process, never inside a web request). The runner takes a database
// lock, so several Strapi processes never run the same job twice.

export type JobHandler = (payload: any) => Promise<JobOutcome | void>;
export type JobOutcome = { retryInSeconds: number; error: string } | { done: true };

const handlers = new Map<string, JobHandler>();

export const registerJob = (type: string, handler: JobHandler) => handlers.set(type, handler);

export async function enqueue(
  type: string,
  payload: unknown,
  opts: { delaySeconds?: number; uniqueKey?: string } = {}
): Promise<void> {
  const q = st().db.query(UID.job);
  const runAt = Date.now() + (opts.delaySeconds || 0) * 1000;
  if (opts.uniqueKey) {
    const existing = await q.findOne({ where: { unique_key: opts.uniqueKey } });
    if (existing) {
      await q.update({
        where: { id: existing.id },
        data: { payload, run_at: Math.min(Number(existing.run_at), runAt) },
      });
      return;
    }
  }
  try {
    await q.create({
      data: {
        job_type: type,
        unique_key: opts.uniqueKey || null,
        payload,
        attempts: 0,
        run_at: runAt,
      },
    });
  } catch {
    // The same unique job was queued by another process meanwhile: one is enough.
  }
}

async function runOne(job: any): Promise<void> {
  const q = st().db.query(UID.job);
  const handler = handlers.get(job.job_type);
  if (!handler) {
    await q.delete({ where: { id: job.id } });
    return;
  }
  let outcome: JobOutcome | void;
  try {
    outcome = await handler(job.payload);
  } catch (error) {
    outcome = { retryInSeconds: 300, error: (error as Error).message };
  }
  if (outcome && 'retryInSeconds' in outcome) {
    if (outcome.retryInSeconds < 0) {
      await log('delivery', `Gave up on ${job.job_type}: ${outcome.error}`, { level: 'warn' });
      await q.delete({ where: { id: job.id } });
      return;
    }
    await q.update({
      where: { id: job.id },
      data: {
        attempts: (job.attempts || 0) + 1,
        run_at: Date.now() + outcome.retryInSeconds * 1000,
        last_error: outcome.error.slice(0, 1000),
      },
    });
    return;
  }
  await q.delete({ where: { id: job.id } });
}

// Runs the jobs that are due. `types` limits the run (the developer commands run only the
// link back before they exit).
export async function runDue(opts: { types?: string[]; limit?: number; where?: any } = {}) {
  const lock = await acquire(`jobs:${(opts.types || ['all']).join(',')}`, 0, 5 * 60_000);
  if (!lock) return 0;
  let count = 0;
  try {
    const where: any = { run_at: { $lte: Date.now() }, ...(opts.where || {}) };
    if (opts.types) where.job_type = { $in: opts.types };
    const due = await st().db.query(UID.job).findMany({
      where,
      orderBy: { run_at: 'asc' },
      limit: opts.limit || 50,
    });
    for (const job of due) {
      await runOne(job);
      count += 1;
    }
  } finally {
    await release(lock);
  }
  return count;
}

export const attemptsOf = async (uniqueKey: string) =>
  (await st().db.query(UID.job).findOne({ where: { unique_key: uniqueKey } }))?.attempts || 0;
