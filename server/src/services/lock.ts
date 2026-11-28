import { randomUUID } from 'node:crypto';
import { st } from '../strapi';
import { UID } from '../models';

// A lock that works across processes and on every database Strapi supports: a row with a
// unique key. Inserting it wins the lock; a row past its expiry is taken over
// (guide/complete-integration.md, "What your CMS needs": a lock per article).

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Lock = { key: string; owner: string };

async function tryAcquire(key: string, ttlMs: number): Promise<Lock | null> {
  const q = st().db.query(UID.lock);
  const owner = randomUUID();
  const now = Date.now();
  try {
    await q.create({ data: { lock_key: key, owner, expires_at: now + ttlMs } });
    return { key, owner };
  } catch {
    // Taken: take it over only when it expired (a process died holding it).
    const row = await q.findOne({ where: { lock_key: key } });
    if (row && Number(row.expires_at) < now) {
      const taken = await st()
        .db.connection(st().db.metadata.get(UID.lock).tableName)
        .where({ lock_key: key, owner: row.owner })
        .update({ owner, expires_at: now + ttlMs });
      if (taken === 1) return { key, owner };
    }
    return null;
  }
}

export async function acquire(key: string, waitMs: number, ttlMs = 60_000): Promise<Lock | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const lock = await tryAcquire(key, ttlMs);
    if (lock) return lock;
    if (Date.now() >= until) return null;
    await sleep(150);
  }
}

export async function release(lock: Lock | null): Promise<void> {
  if (!lock) return;
  await st().db.query(UID.lock).deleteMany({ where: { lock_key: lock.key, owner: lock.owner } });
}

export async function withLock<T>(
  key: string,
  waitMs: number,
  ttlMs: number,
  fn: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  const lock = await acquire(key, waitMs, ttlMs);
  if (!lock) return { ok: false };
  try {
    return { ok: true, value: await fn() };
  } finally {
    await release(lock);
  }
}
