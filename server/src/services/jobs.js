"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.attemptsOf = exports.registerJob = void 0;
exports.enqueue = enqueue;
exports.runDue = runDue;
const strapi_1 = require("../strapi");
const models_1 = require("../models");
const lock_1 = require("./lock");
const log_1 = require("./log");
const handlers = new Map();
const registerJob = (type, handler) => handlers.set(type, handler);
exports.registerJob = registerJob;
async function enqueue(type, payload, opts = {}) {
    const q = (0, strapi_1.st)().db.query(models_1.UID.job);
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
    }
    catch {
        // The same unique job was queued by another process meanwhile: one is enough.
    }
}
async function runOne(job) {
    const q = (0, strapi_1.st)().db.query(models_1.UID.job);
    const handler = handlers.get(job.job_type);
    if (!handler) {
        await q.delete({ where: { id: job.id } });
        return;
    }
    let outcome;
    try {
        outcome = await handler(job.payload);
    }
    catch (error) {
        outcome = { retryInSeconds: 300, error: error.message };
    }
    if (outcome && 'retryInSeconds' in outcome) {
        if (outcome.retryInSeconds < 0) {
            await (0, log_1.log)('delivery', `Gave up on ${job.job_type}: ${outcome.error}`, { level: 'warn' });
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
async function runDue(opts = {}) {
    const lock = await (0, lock_1.acquire)(`jobs:${(opts.types || ['all']).join(',')}`, 0, 5 * 60000);
    if (!lock)
        return 0;
    let count = 0;
    try {
        const where = { run_at: { $lte: Date.now() }, ...(opts.where || {}) };
        if (opts.types)
            where.job_type = { $in: opts.types };
        const due = await (0, strapi_1.st)().db.query(models_1.UID.job).findMany({
            where,
            orderBy: { run_at: 'asc' },
            limit: opts.limit || 50,
        });
        for (const job of due) {
            await runOne(job);
            count += 1;
        }
    }
    finally {
        await (0, lock_1.release)(lock);
    }
    return count;
}
const attemptsOf = async (uniqueKey) => { var _a; return ((_a = (await (0, strapi_1.st)().db.query(models_1.UID.job).findOne({ where: { unique_key: uniqueKey } }))) === null || _a === void 0 ? void 0 : _a.attempts) || 0; };
exports.attemptsOf = attemptsOf;
