// The publication mode of a delivery (guide/1-article-delivery.md, "Publication mode";
// guide/complete-integration.md, "Publication state and dates").

export type Requested =
  | { mode: 'none' }
  | { mode: 'draft' }
  | { mode: 'publish' }
  | { mode: 'schedule'; at: Date };

const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

export function requestedMode(publication: unknown, ignorePublicationMode: boolean, now = new Date()): Requested {
  if (!publication || typeof publication !== 'object') return { mode: 'none' };
  const { mode, at } = publication as { mode?: unknown; at?: unknown };
  if (mode === 'draft') return { mode: 'draft' };
  if (mode !== 'publish' && mode !== 'schedule') return { mode: 'none' };
  // The site may keep Tribune Desk from publishing: publish and schedule then count as a
  // missing publication.
  if (ignorePublicationMode) return { mode: 'none' };
  if (mode === 'publish') return { mode: 'publish' };
  // An `at` without an offset, or one we cannot read, is ignored like an unknown field.
  if (typeof at !== 'string' || !OFFSET.test(at.trim())) return { mode: 'none' };
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return { mode: 'none' };
  // An `at` already past is published now.
  if (when.getTime() <= now.getTime()) return { mode: 'publish' };
  return { mode: 'schedule', at: when };
}

export type PostState = { status: 'draft' } | { status: 'scheduled'; at: Date } | { status: 'published'; at: Date };

export function answerOf(state: PostState) {
  if (state.status === 'draft') return { status: 'draft', at: null };
  return { status: state.status, at: state.at.toISOString() };
}

// Is the first `sent_at` older than the second? Unreadable times never count as older.
export function isOlder(sentAt: unknown, stored: unknown): boolean {
  if (typeof sentAt !== 'string' || typeof stored !== 'string') return false;
  const a = Date.parse(sentAt);
  const b = Date.parse(stored);
  return !Number.isNaN(a) && !Number.isNaN(b) && a < b;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
