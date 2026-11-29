import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { generateApiKey, generateWebhookSecret, hashKey, newId, type Mode } from './ids.js';
import type { Store } from './store.js';

/** Rotas internas da plataforma (onboarding de lojistas). Protegidas por ADMIN_TOKEN. */
export function adminRoutes(store: Store, adminToken: string) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const got = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '');
    const want = Buffer.from(adminToken);
    if (!adminToken || got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ data: null, error: 'forbidden' }, 403);
    await next();
  });

  const issue = async (merchantId: string, mode: Mode) => {
    const key = generateApiKey(mode);
    await store.createApiKey({ id: newId('key'), merchantId, mode, hash: hashKey(key), prefix: key.slice(0, 12) });
    return key;
  };

  // Cria lojista + chaves de teste e produção (as chaves só aparecem nesta resposta)
  app.post('/merchants', async c => {
    const b = z.object({ name: z.string().min(2).max(120), live: z.boolean().default(true) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }' }, 400);
    const merchantId = newId('mer');
    await store.createMerchant({ id: merchantId, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret() });
    const keys = { test: await issue(merchantId, 'test'), ...(b.data.live ? { live: await issue(merchantId, 'live') } : {}) };
    return c.json({ data: { merchantId, name: b.data.name, apiKeys: keys, warning: 'Guarde as chaves agora: elas não serão exibidas de novo.' }, error: null }, 201);
  });

  // Renomeia lojista
  app.patch('/merchants/:id', async c => {
    const b = z.object({ name: z.string().min(2).max(120) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }' }, 400);
    const m = await store.getMerchant(c.req.param('id'));
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    await store.updateMerchantName(m.id, b.data.name);
    return c.json({ data: { merchantId: m.id, name: b.data.name }, error: null });
  });

  // Emite uma nova chave para lojista existente
  app.post('/merchants/:id/keys', async c => {
    const m = await store.getMerchant(c.req.param('id'));
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    const mode = (c.req.query('mode') === 'live' ? 'live' : 'test') as Mode;
    return c.json({ data: { merchantId: m.id, mode, apiKey: await issue(m.id, mode) }, error: null }, 201);
  });

  return app;
}
