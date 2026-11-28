import { st } from '../strapi';
import { UID } from '../models';
import { attributeAt, type Target } from './posts';
import type { Settings } from './settings';

// Choosing the author (guide/complete-integration.md, "Choosing the author"): `sent_by`,
// then `author`; for each, the mapping of Tribune Desk ids first, then the same e-mail;
// otherwise the default author. People seen are remembered for the mapping screen.

type Person = { id?: string; name?: string; email?: string } | null | undefined;

export function authorTarget(t: Target): string | null {
  const path = t.fields.author;
  if (!path) return null;
  const attr = attributeAt(t.ct, path);
  return attr?.type === 'relation' ? attr.target : null;
}

export async function remember(people: Person[]) {
  const q = st().db.query(UID.person);
  for (const p of people) {
    if (!p?.id) continue;
    const data = { name: p.name || '', email: p.email || '', last_seen: new Date() };
    const row = await q.findOne({ where: { td_id: p.id } });
    if (row) await q.update({ where: { id: row.id }, data });
    else await q.create({ data: { td_id: p.id, ...data } }).catch(() => undefined);
  }
}

export async function chooseAuthor(s: Settings, t: Target, body: any): Promise<string | null> {
  const authorUid = authorTarget(t);
  if (!authorUid) return null;
  const docs = st().documents(authorUid);
  for (const person of [body.sent_by, body.author] as Person[]) {
    if (!person) continue;
    const mapped = person.id ? s.peopleMap[person.id] : undefined;
    if (mapped && (await docs.findOne({ documentId: mapped }))) return mapped;
    if (person.email && s.authorEmailField && st().contentType(authorUid).attributes[s.authorEmailField]) {
      const match = await docs.findFirst({ filters: { [s.authorEmailField]: { $eqi: person.email } } });
      if (match) return match.documentId;
    }
  }
  if (s.defaultAuthor && (await docs.findOne({ documentId: s.defaultAuthor }))) return s.defaultAuthor;
  return null;
}

export function authorName(s: Settings, author: any): string {
  if (!author) return '';
  return String(author[s.authorNameField] || author.documentId || '');
}
