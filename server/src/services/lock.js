"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.acquire = acquire;
exports.release = release;
exports.withLock = withLock;
const node_crypto_1 = require("node:crypto");
const strapi_1 = require("../strapi");
const models_1 = require("../models");
// A lock that works across processes and on every database Strapi supports: a row with a
// unique key. Inserting it wins the lock; a row past its expiry is taken over
// (guide/complete-integration.md, "What your CMS needs": a lock per article).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tryAcquire(key, ttlMs) {
    const q = (0, strapi_1.st)().db.query(models_1.UID.lock);
    const owner = (0, node_crypto_1.randomUUID)();
    const now = Date.now();
    try {
        await q.create({ data: { lock_key: key, owner, expires_at: now + ttlMs } });
        return { key, owner };
    }
    catch {
        // Taken: take it over only when it expired (a process died holding it).
        const row = await q.findOne({ where: { lock_key: key } });
        if (row && Number(row.expires_at) < now) {
            const taken = await (0, strapi_1.st)()
                .db.connection((0, strapi_1.st)().db.metadata.get(models_1.UID.lock).tableName)
                .where({ lock_key: key, owner: row.owner })
                .update({ owner, expires_at: now + ttlMs });
            if (taken === 1)
                return { key, owner };
        }
        return null;
    }
}
async function acquire(key, waitMs, ttlMs = 60000) {
    const until = Date.now() + waitMs;
    for (;;) {
        const lock = await tryAcquire(key, ttlMs);
        if (lock)
            return lock;
        if (Date.now() >= until)
            return null;
        await sleep(150);
    }
}
async function release(lock) {
    if (!lock)
        return;
    await (0, strapi_1.st)().db.query(models_1.UID.lock).deleteMany({ where: { lock_key: lock.key, owner: lock.owner } });
}
async function withLock(key, waitMs, ttlMs, fn) {
    const lock = await acquire(key, waitMs, ttlMs);
    if (!lock)
        return { ok: false };
    try {
        return { ok: true, value: await fn() };
    }
    finally {
        await release(lock);
    }
}
