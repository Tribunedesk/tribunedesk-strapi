import { AsyncLocalStorage } from 'node:async_hooks';

// Strapi sets a global `strapi` once it has loaded; every service reads it from here.
export const st = (): any => (globalThis as any).strapi;

// Marks work the plugin does itself (a delivery, applying the media feed), so the hooks
// that watch editors' changes leave it alone.
export const internal = new AsyncLocalStorage<{ reason: string }>();
export const isInternal = (reason?: string) => {
  const ctx = internal.getStore();
  return Boolean(ctx && (!reason || ctx.reason === reason));
};
