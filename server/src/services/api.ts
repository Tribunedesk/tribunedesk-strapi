import { getSettings } from './settings';

// The client of the Tribune Desk CMS API: a timeout on every call, no redirects while the
// token is sent, and `https` only, except a loopback address used by tests
// (guide/complete-integration.md, "What your CMS needs" and "Settings and operation").

export type ApiResult = { status: number; json: any; retryAfter: number | null };

export class ApiUnavailable extends Error {}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function checkApiBase(base: string): string | null {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return 'The API address is not a URL.';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return null;
  return 'The API address must be https.';
}

function retryAfterOf(res: Response, json: any): number | null {
  if (json && typeof json.retry_after === 'number') return json.retry_after;
  const header = res.headers.get('retry-after');
  if (!header) return null;
  if (/^\d+$/.test(header)) return Number(header);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

export async function call(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  timeoutMs = 10_000
): Promise<ApiResult> {
  const s = await getSettings();
  if (!s.cmsToken) throw new ApiUnavailable('No Tribune Desk API token is set.');
  const problem = checkApiBase(s.apiBase);
  if (problem) throw new ApiUnavailable(problem);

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
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, retryAfter: retryAfterOf(res, json) };
}

// README, "Retries": 429, 5xx and network errors are retried later; other 4xx are not.
export const isRetryable = (status: number) => status === 429 || status >= 500;
