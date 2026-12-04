import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { generateApiKey, generateWebhookSecret, hashKey, newId, type Mode } from './ids.js';
import { PERMISSIONS, parsePermissions } from './permissions.js';
import type { Store } from './store.js';
import { tierOrDefault } from './fees.js';

/** Rotas internas da plataforma (onboarding de lojistas). Protegidas por ADMIN_TOKEN. */
export function adminRoutes(store: Store, adminToken: string) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const got = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '');
    const want = Buffer.from(adminToken);
    if (!adminToken || got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ data: null, error: 'forbidden' }, 403);
    await next();
  });

  const issueWithId = async (merchantId: string, mode: Mode, permissions: string[] | null = null) => {
    const key = generateApiKey(mode);
    const id = newId('key');
    await store.createApiKey({ id, merchantId, mode, hash: hashKey(key), prefix: key.slice(0, 12), permissions });
    return { key, id };
  };
  const issue = async (merchantId: string, mode: Mode, permissions: string[] | null = null) => (await issueWithId(merchantId, mode, permissions)).key;

  // Lista as permissões que uma chave pode receber
  app.get('/permissions', c => c.json({ data: PERMISSIONS, error: null }));

  // Cria lojista + chaves de teste e produção (as chaves só aparecem nesta resposta).
  // Lojista criado pelo admin (Donas / Dona Maria Pix, Splittpeças, apps da Vertal) = faixa 'platform' (taxa cheia),
  // salvo "feeTier": "developer" no corpo.
  app.post('/merchants', async c => {
    const b = z.object({ name: z.string().min(2).max(120), live: z.boolean().default(true), feeTier: z.enum(['platform', 'developer']).default('platform') })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }' }, 400);
    const merchantId = newId('mer');
    await store.createMerchant({ id: merchantId, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier: b.data.feeTier });
    const keys = { test: await issue(merchantId, 'test'), ...(b.data.live ? { live: await issue(merchantId, 'live') } : {}) };
    return c.json({ data: { merchantId, name: b.data.name, feeTier: b.data.feeTier, apiKeys: keys, warning: 'Guarde as chaves agora: elas não serão exibidas de novo.' }, error: null }, 201);
  });

  // Renomeia lojista, troca a faixa de taxa e/ou aprova para produção:
  // { "name"?: "...", "feeTier"?: "platform" | "developer" | "owner", "liveApproved"?: true | false }
  // 'owner' = loja do dono da Vertal (Pix R$ 0,00; boleto e cartão = plataforma).
  // liveApproved: true libera a loja para criar chaves sp_live_ no app (/app → Integração). false tira a liberação
  // (as chaves sp_live_ já criadas continuam valendo até serem revogadas).
  app.patch('/merchants/:id', async c => {
    const b = z.object({ name: z.string().min(2).max(120).optional(), feeTier: z.enum(['platform', 'developer', 'owner']).optional(), liveApproved: z.boolean().optional() })
      .refine(v => v.name !== undefined || v.feeTier !== undefined || v.liveApproved !== undefined).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }, { "feeTier": "platform" | "developer" | "owner" } e/ou { "liveApproved": true | false }' }, 400);
    const m = await store.getMerchant(c.req.param('id'));
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    if (b.data.name !== undefined) await store.updateMerchantName(m.id, b.data.name);
    if (b.data.feeTier !== undefined) await store.updateMerchantFeeTier(m.id, b.data.feeTier);
    if (b.data.liveApproved !== undefined) await store.setMerchantLiveApproved(m.id, b.data.liveApproved);
    const after = await store.getMerchant(m.id);
    return c.json({ data: { merchantId: m.id, name: after?.name ?? m.name, feeTier: tierOrDefault(after?.feeTier), liveApproved: !!after?.liveApprovedAt }, error: null });
  });

  // Procura a loja pelo e-mail de login do app (só dados públicos: nunca chaves, senha ou segredos).
  app.get('/merchants/lookup', async c => {
    const email = (c.req.query('email') || '').trim().toLowerCase();
    if (!email.includes('@')) return c.json({ data: null, error: 'Envie ?email=...' }, 400);
    const u = await store.findUserByEmail(email);
    if (!u) return c.json({ data: [], error: null });
    const m = await store.getMerchant(u.merchantId);
    if (!m) return c.json({ data: [], error: null });
    const keys = (await store.listApiKeys(m.id)).filter(k => !k.revokedAt);
    const ids = await store.listIdentities(u.id);
    return c.json({ data: [{
      merchantId: m.id, name: m.name, feeTier: tierOrDefault(m.feeTier), whiteLabel: !!m.brand?.whiteLabel, liveApproved: !!m.liveApprovedAt,
      user: { id: u.id, email: u.email, hasPassword: !!u.passwordHash, hasTaxId: !!u.taxId, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt },
      logins: ids.map(i => ({ provider: i.provider, email: i.email })),
      activeKeys: { test: keys.filter(k => k.mode === 'test').length, live: keys.filter(k => k.mode === 'live').length },
    }], error: null });
  });

  // Emite uma nova chave para lojista existente.
  // Corpo opcional: { "permissions": ["CHECKOUT:CREATE", "CUSTOMER:READ"] }. Sem permissões = acesso total.
  // As permissões não mudam depois: para trocar o acesso, emita outra chave.
  app.post('/merchants/:id/keys', async c => {
    const m = await store.getMerchant(c.req.param('id'));
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    const mode = (c.req.query('mode') === 'live' ? 'live' : 'test') as Mode;
    const b = (await c.req.json().catch(() => ({}))) as { permissions?: unknown };
    let permissions: string[] | null;
    try { permissions = parsePermissions(b.permissions ?? c.req.query('permissions')); } catch (e) {
      return c.json({ data: null, error: (e as Error).message }, 400);
    }
    if (permissions && !permissions.length) return c.json({ data: null, error: 'Informe ao menos uma permissão' }, 400);
    const k = await issueWithId(m.id, mode, permissions);
    return c.json({ data: { merchantId: m.id, mode, permissions: permissions ?? 'ALL', apiKey: k.key, keyId: k.id }, error: null }, 201);
  });

  // Revoga uma chave do lojista (a chave para de funcionar na hora).
  app.post('/merchants/:id/keys/:keyId/revoke', async c => {
    const done = await store.revokeApiKey(c.req.param('id'), c.req.param('keyId'));
    if (!done) return c.json({ data: null, error: 'Chave não encontrada ou já revogada' }, 404);
    return c.json({ data: { revoked: true }, error: null });
  });

  return app;
}
