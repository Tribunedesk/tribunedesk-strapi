import { st } from '../strapi';
import type { FieldMap, Settings } from './settings';

// Everything that knows how the target content type looks. The field mapping of the
// settings screen names the attributes; a mapped name the content type does not have is
// ignored, so the same plugin fits another schema by configuration.

export type Target = {
  uid: string;
  ct: any;
  fields: Partial<Record<keyof FieldMap, string>>;
  localized: boolean;
};

export function target(s: Settings): Target {
  const ct = st().contentType(s.contentType);
  if (!ct) throw new Error(`The content type ${s.contentType} does not exist.`);
  if (!ct.options?.draftAndPublish) {
    throw new Error(`The content type ${s.contentType} must have Draft & Publish on.`);
  }
  const fields: Target['fields'] = {};
  for (const [key, path] of Object.entries(s.fields) as [keyof FieldMap, string][]) {
    if (path && attributeAt(ct, path)) fields[key] = path;
  }
  return { uid: s.contentType, ct, fields, localized: Boolean(ct.pluginOptions?.i18n?.localized) };
}

// `seo.metaTitle` reaches into a single component.
export function attributeAt(ct: any, path: string): any {
  const [head, sub] = path.split('.');
  const attr = ct.attributes?.[head];
  if (!attr) return undefined;
  if (!sub) return attr;
  if (attr.type !== 'component' || attr.repeatable) return undefined;
  return st().components[attr.component]?.attributes?.[sub];
}

export function getPath(doc: any, path?: string): any {
  if (!doc || !path) return undefined;
  const [head, sub] = path.split('.');
  return sub ? doc[head]?.[sub] : doc[head];
}

export function populateOf(t: Target): any {
  const populate: Record<string, any> = {};
  for (const path of Object.values(t.fields)) {
    if (!path) continue;
    const head = path.split('.')[0];
    const attr = t.ct.attributes[head];
    if (['relation', 'media', 'component'].includes(attr?.type)) populate[head] = true;
  }
  return populate;
}

const docs = (t: Target) => st().documents(t.uid);

export async function getDraft(t: Target, documentId: string) {
  return docs(t).findOne({ documentId, status: 'draft', populate: populateOf(t) });
}

export async function getPublished(t: Target, documentId: string) {
  return docs(t).findOne({ documentId, status: 'published', populate: populateOf(t) });
}

// Writes the mapped values into a data object for the Document Service. A component path
// keeps the component's other values.
export function setPath(t: Target, data: any, current: any, key: keyof FieldMap, value: any) {
  const path = t.fields[key];
  if (!path) return;
  const [head, sub] = path.split('.');
  if (!sub) {
    data[head] = value;
    return;
  }
  const base = data[head] || stripComponent(current?.[head]) || {};
  data[head] = { ...base, [sub]: value };
}

function stripComponent(value: any) {
  if (!value || typeof value !== 'object') return null;
  const { id, __component, ...rest } = value;
  return rest;
}

export const relationValue = (t: Target, key: keyof FieldMap, documentIds: string[]) => {
  const attr = attributeAt(t.ct, t.fields[key]!);
  const many = ['manyToMany', 'oneToMany'].includes(attr?.relation);
  return { set: (many ? documentIds : documentIds.slice(0, 1)).map((documentId) => ({ documentId })) };
};

export async function uniqueSlug(t: Target, title: string): Promise<string | undefined> {
  const path = t.fields.slug;
  if (!path || t.ct.attributes[path]?.type !== 'uid') return undefined;
  const uid = st().plugin('content-manager')?.service('uid');
  if (uid?.generateUIDField) {
    return uid.generateUIDField({ contentTypeUID: t.uid, field: path, data: { [t.ct.attributes[path].targetField || 'title']: title } });
  }
  return undefined;
}

export async function create(t: Target, data: any, locale?: string) {
  return docs(t).create({ data, ...(locale ? { locale } : {}), populate: populateOf(t) });
}

export async function updateDraft(t: Target, documentId: string, data: any) {
  return docs(t).update({ documentId, data, populate: populateOf(t) });
}

export async function publish(t: Target, documentId: string) {
  return docs(t).publish({ documentId });
}

// A published post that gets a late featured image or empty SEO fields (the right column
// of guide/complete-integration.md, "What each send changes") is written on both rows
// without publishing the draft, which may hold an editor's unpublished changes.
export async function fillPublic(t: Target, documentId: string, data: any) {
  if (!Object.keys(data).length) return;
  const draft = await getDraft(t, documentId);
  const published = await getPublished(t, documentId);
  for (const row of [draft, published]) {
    if (!row) continue;
    await st().db.query(t.uid).update({ where: { id: row.id }, data: dbData(t, data, row) });
  }
}

// Turns Document Service data into database query data for fillPublic.
function dbData(t: Target, data: any, row: any) {
  const out: any = {};
  for (const [key, value] of Object.entries(data)) {
    const attr = t.ct.attributes[key];
    if (attr?.type === 'component') {
      out[key] = row[key]?.id ? { id: row[key].id, ...(value as any) } : value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function permalinkOf(s: Settings, t: Target, doc: any): string | null {
  if (!doc || !s.siteUrl) return null;
  const slug = getPath(doc, t.fields.slug) || doc.documentId;
  return s.permalinkPattern
    .replace('{siteUrl}', s.siteUrl)
    .replace('{slug}', encodeURIComponent(String(slug)))
    .replace('{documentId}', doc.documentId)
    .replace('{id}', String(doc.id));
}

// Built without the current user: there is none during a delivery
// (guide/1-article-delivery.md, "Fields of your answer", edit_url).
export const editUrlOf = (s: Settings, t: Target, documentId: string) =>
  `${s.adminUrl}/admin/content-manager/collection-types/${t.uid}/${documentId}`;
