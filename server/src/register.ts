import type { Core } from '@strapi/strapi';
import { models } from './models';
import { registerDocumentHooks } from './services/hooks';
import { registerMediaHooks } from './services/media';

const MAX_BODY = 2 * 1024 * 1024;

function readRaw(req: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const register = ({ strapi }: { strapi: Core.Strapi }) => {
  for (const model of models) (strapi as any).get('models').add(model);

  // Strapi parses every JSON body (`strapi::body`) before a plugin route runs, and the
  // signature is checked on the raw bytes (guide/1-article-delivery.md, "Verifying the
  // signature", step 1). Application middlewares are mounted at bootstrap, so this one,
  // added at register, runs before the body parser: it keeps the raw bytes of the webhook
  // only, and marks the body as binary so the parser leaves it alone.
  const prefix = (strapi.config.get('api.rest.prefix', '/api') as string).replace(/\/+$/, '');
  const webhookPath = `${prefix}/tribunedesk/webhook`;
  strapi.server.use(async (ctx: any, next: () => Promise<unknown>) => {
    if (ctx.method === 'POST' && (ctx.path === webhookPath || ctx.path === `${webhookPath}/`)) {
      try {
        ctx.state.tribunedeskRawBody = await readRaw(ctx.req);
      } catch (error) {
        ctx.status = (error as any).status || 400;
        ctx.body = { error: 'unreadable body' };
        return;
      }
      ctx.request.headers['content-type'] = 'application/octet-stream';
    }
    await next();
  });

  registerDocumentHooks(strapi);
  registerMediaHooks(strapi);
};

export default register;
