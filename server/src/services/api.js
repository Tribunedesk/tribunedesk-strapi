"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isRetryable = exports.ApiUnavailable = void 0;
exports.checkApiBase = checkApiBase;
exports.call = call;
const settings_1 = require("./settings");
class ApiUnavailable extends Error {
}
exports.ApiUnavailable = ApiUnavailable;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
function checkApiBase(base) {
    let url;
    try {
        url = new URL(base);
    }
    catch {
        return 'The API address is not a URL.';
    }
    if (url.protocol === 'https:')
        return null;
    if (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
        return null;
    return 'The API address must be https.';
}
function retryAfterOf(res, json) {
    if (json && typeof json.retry_after === 'number')
        return json.retry_after;
    const header = res.headers.get('retry-after');
    if (!header)
        return null;
    if (/^\d+$/.test(header))
        return Number(header);
    const date = Date.parse(header);
    return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}
async function call(method, path, body, timeoutMs = 10000) {
    const s = await (0, settings_1.getSettings)();
    if (!s.cmsToken)
        throw new ApiUnavailable('No Tribune Desk API token is set.');
    const problem = checkApiBase(s.apiBase);
    if (problem)
        throw new ApiUnavailable(problem);
    const res = await fetch(`${s.apiBase}${path}`, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
            Authorization: `Bearer ${s.cmsToken}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            'User-Agent': 'strapi-plugin-tribunedesk',
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch {
        json = null;
    }
    return { status: res.status, json, retryAfter: retryAfterOf(res, json) };
}
// README, "Retries": 429, 5xx and network errors are retried later; other 4xx are not.
const isRetryable = (status) => status === 429 || status >= 500;
exports.isRetryable = isRetryable;
