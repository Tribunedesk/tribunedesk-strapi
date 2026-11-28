"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOLERANCE_SECONDS = void 0;
exports.verifySignature = verifySignature;
const node_crypto_1 = require("node:crypto");
// Standard Webhooks check (guide/1-article-delivery.md, "Verifying the signature"):
// HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{raw body}` with the base64 key after
// `whsec_`, any `v1,` signature may match, compared in constant time, and the timestamp
// within 5 minutes of our clock.
exports.TOLERANCE_SECONDS = 300;
const keyOf = (secret) => {
    const s = secret.trim();
    if (!s.startsWith('whsec_'))
        return null;
    const key = Buffer.from(s.slice('whsec_'.length), 'base64');
    return key.length > 0 ? key : null;
};
function verifySignature(secrets, headers, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {
    const { id, timestamp, signature } = headers;
    if (!id || !timestamp || !signature)
        return false;
    if (!/^\d+$/.test(timestamp))
        return false;
    if (Math.abs(nowSeconds - Number(timestamp)) > exports.TOLERANCE_SECONDS)
        return false;
    const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), rawBody]);
    const offered = signature
        .split(' ')
        .filter((part) => part.startsWith('v1,'))
        .map((part) => Buffer.from(part.slice(3), 'base64'));
    for (const secret of secrets) {
        const key = keyOf(secret);
        if (!key)
            continue;
        const expected = (0, node_crypto_1.createHmac)('sha256', key).update(signed).digest();
        for (const candidate of offered) {
            if (candidate.length === expected.length && (0, node_crypto_1.timingSafeEqual)(candidate, expected)) {
                return true;
            }
        }
    }
    return false;
}
