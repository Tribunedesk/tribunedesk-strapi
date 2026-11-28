import { st } from '../strapi';

// Settings live in the plugin store (the database); the environment wins for the secret,
// the token and the addresses, so production can keep them out of the database
// (guide/complete-integration.md, "Settings and operation").

export type FieldMap = {
  title: string;
  slug: string;
  excerpt: string;
  body: string;
  featuredImage: string;
  author: string;
  categories: string;
  tags: string;
  seoTitle: string;
  metaDescription: string;
  focusKeyphrase: string;
  aiProvenance: string;
  socialExclude: string;
};

export type Settings = {
  webhookSecret: string;
  cmsToken: string;
  apiBase: string;
  siteUrl: string;
  adminUrl: string;
  permalinkPattern: string;
  contentType: string;
  fields: FieldMap;
  termNameField: string;
  authorNameField: string;
  authorEmailField: string;
  defaultAuthor: string;
  peopleMap: Record<string, string>;
  publishImmediately: boolean;
  ignorePublicationMode: boolean;
  teaserAsExcerpt: boolean;
  mediaEnabled: boolean;
  mediaFields: { alt: string; caption: string; title: string };
  mediaBaseUrl: string;
};

export const DEFAULTS: Settings = {
  webhookSecret: '',
  cmsToken: '',
  apiBase: 'https://api.tribunedesk.com',
  siteUrl: '',
  adminUrl: '',
  permalinkPattern: '{siteUrl}/{slug}',
  contentType: 'api::article.article',
  fields: {
    title: 'title',
    slug: 'slug',
    excerpt: 'lead',
    body: 'content',
    featuredImage: 'cover',
    author: 'author',
    categories: 'category',
    tags: 'tags',
    seoTitle: 'seo.metaTitle',
    metaDescription: 'seo.metaDescription',
    focusKeyphrase: 'seo.keywords',
    aiProvenance: 'aiProvenance',
    socialExclude: 'noFacebook',
  },
  termNameField: 'name',
  authorNameField: 'name',
  authorEmailField: 'email',
  defaultAuthor: '',
  peopleMap: {},
  publishImmediately: false,
  ignorePublicationMode: false,
  teaserAsExcerpt: false,
  mediaEnabled: false,
  mediaFields: { alt: 'alternativeText', caption: 'caption', title: '' },
  mediaBaseUrl: '',
};

const ENV = {
  webhookSecret: 'TD_WEBHOOK_SECRET',
  cmsToken: 'TD_CMS_TOKEN',
  apiBase: 'TD_API_BASE',
  siteUrl: 'TD_SITE_URL',
  adminUrl: 'TD_ADMIN_URL',
  mediaBaseUrl: 'TD_MEDIA_BASE_URL',
} as const;

const store = () => st().store({ type: 'plugin', name: 'tribunedesk' });

export async function readStored(): Promise<Partial<Settings>> {
  return ((await store().get({ key: 'settings' })) as Partial<Settings>) || {};
}

export async function getSettings(): Promise<Settings> {
  const stored = await readStored();
  const merged: Settings = {
    ...DEFAULTS,
    ...stored,
    fields: { ...DEFAULTS.fields, ...(stored.fields || {}) },
    mediaFields: { ...DEFAULTS.mediaFields, ...(stored.mediaFields || {}) },
    peopleMap: { ...(stored.peopleMap || {}) },
  };
  for (const [key, name] of Object.entries(ENV)) {
    const value = process.env[name];
    if (value) (merged as any)[key] = value;
  }
  merged.apiBase = merged.apiBase.replace(/\/+$/, '');
  merged.siteUrl = merged.siteUrl.replace(/\/+$/, '');
  merged.adminUrl = (merged.adminUrl || defaultAdminUrl()).replace(/\/+$/, '');
  return merged;
}

function defaultAdminUrl(): string {
  const url = st().config.get('server.url') as string | undefined;
  if (url && /^https?:\/\//.test(url)) return url;
  const port = st().config.get('server.port', 1337);
  return `http://localhost:${port}`;
}

export const fromEnv = (key: keyof typeof ENV) => Boolean(process.env[ENV[key]]);

// A secret may hold two values during a rotation (guide/1-article-delivery.md, Rotation).
export const secretsOf = (s: Settings) => s.webhookSecret.split(/[\s,]+/).filter(Boolean);

export async function saveSettings(input: Partial<Settings>): Promise<void> {
  const stored = await readStored();
  const next: any = { ...stored, ...input };
  for (const key of ['webhookSecret', 'cmsToken'] as const) {
    // An empty or masked value from the screen keeps the stored secret.
    if (input[key] === undefined || input[key] === '' || String(input[key]).includes('•')) {
      next[key] = stored[key] || '';
    }
  }
  if (input.fields) next.fields = { ...DEFAULTS.fields, ...input.fields };
  await store().set({ key: 'settings', value: next });
}

export async function getState<T>(key: string, fallback: T): Promise<T> {
  const value = await store().get({ key });
  return (value as T) ?? fallback;
}

export async function setState(key: string, value: unknown): Promise<void> {
  await store().set({ key, value: value as any });
}

export const mask = (value: string) => (value ? `${value.slice(0, 6)}••••••${value.slice(-2)}` : '');
