import { createHmac, timingSafeEqual } from 'node:crypto';

// Standard Webhooks check (guide/1-article-delivery.md, "Verifying the signature"):
// HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{raw body}` with the base64 key after
// `whsec_`, any `v1,` signature may match, compared in constant time, and the timestamp
// within 5 minutes of our clock.
export const TOLERANCE_SECONDS = 300;

export type SignatureHeaders = {
  id?: string | null;
  timestamp?: string | null;
  signature?: string | null;
};

const keyOf = (secret: string): Buffer | null => {
  const s = secret.trim();
  if (!s.startsWith('whsec_')) return null;
  const key = Buffer.from(s.slice('whsec_'.length), 'base64');
  return key.length > 0 ? key : null;
};

export function verifySignature(
  secrets: string[],
  headers: SignatureHeaders,
  rawBody: Buffer,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), rawBody]);
  const offered = signature
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .map((part) => Buffer.from(part.slice(3), 'base64'));

  for (const secret of secrets) {
    const key = keyOf(secret);
    if (!key) continue;
    const expected = createHmac('sha256', key).update(signed).digest();
    for (const candidate of offered) {
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
        return true;
      }
    }
  }
  return false;
}
