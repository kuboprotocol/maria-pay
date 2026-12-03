import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { generateApiKey, generateWebhookSecret, hashKey, newId, type Mode } from './ids.js';
import { PERMISSIONS, parsePermissions } from './permissions.js';
import { CaixinhaError, MAX_CAIXINHAS, type Store } from './store.js';

/** Rotas internas da plataforma (onboarding de lojistas). Protegidas por ADMIN_TOKEN. */
export function adminRoutes(store: Store, adminToken: string) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const got = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '');
    const want = Buffer.from(adminToken);
    if (!adminToken || got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ data: null, error: 'forbidden' }, 403);
    await next();
  });

  const issue = async (merchantId: string, mode: Mode, permissions: string[] | null = null) => {
    const key = generateApiKey(mode);
    await store.createApiKey({ id: newId('key'), merchantId, mode, hash: hashKey(key), prefix: key.slice(0, 12), permissions });
    return key;
  };

  // Lista as permissões que uma chave pode receber
  app.get('/permissions', c => c.json({ data: PERMISSIONS, error: null }));

  // Cria lojista + chaves de teste e produção (as chaves só aparecem nesta resposta)
  app.post('/merchants', async c => {
    const b = z.object({ name: z.string().min(2).max(120), live: z.boolean().default(true), accountId: z.string().min(4).max(64).optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }' }, 400);
    if (b.data.accountId && !(await store.getAccount(b.data.accountId))) return c.json({ data: null, error: 'Conta não encontrada' }, 404);
    const merchantId = newId('mer');
    try {
      // com accountId: a loja nasce como caixinha dessa conta (até 10); sem: conta própria, como antes
      await store.createMerchant({ id: merchantId, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret(), ...(b.data.accountId ? { accountId: b.data.accountId } : {}) });
    } catch (e) {
      if (e instanceof CaixinhaError && e.code === 'limite') return c.json({ data: null, error: `Esta conta já tem ${MAX_CAIXINHAS} caixinhas (limite)` }, 409);
      throw e;
    }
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
    return c.json({ data: { merchantId: m.id, mode, permissions: permissions ?? 'ALL', apiKey: await issue(m.id, mode, permissions) }, error: null }, 201);
  });

  // ---------- Caixinhas: conta com até 10 caixinhas (cada caixinha é um lojista) ----------
  // Cria uma conta vazia (ex.: Vertal Company, CNPJ da Vertal)
  app.post('/accounts', async c => {
    const b = z.object({ name: z.string().min(2).max(120), taxId: z.string().max(20).optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "name": "..." }' }, 400);
    const id = newId('acc');
    await store.createAccount({ id, name: b.data.name, taxId: b.data.taxId ? b.data.taxId.replace(/\D/g, '') : null, createdAt: new Date() });
    return c.json({ data: { accountId: id, name: b.data.name }, error: null }, 201);
  });

  // Conta e caixinhas (só leitura)
  app.get('/accounts/:id', async c => {
    const a = await store.getAccount(c.req.param('id'));
    if (!a) return c.json({ data: null, error: 'Conta não encontrada' }, 404);
    const list = await store.listCaixinhas(a.id);
    return c.json({ data: { ...a, limit: MAX_CAIXINHAS, caixinhas: list.map(m => ({ id: m.id, name: m.name })) }, error: null });
  });

  // Conta de um lojista (cria a conta própria se ele for de antes da migração 008)
  app.get('/merchants/:id/account', async c => {
    const m = await store.getMerchant(c.req.param('id'));
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    return c.json({ data: { merchantId: m.id, accountId: m.accountId ?? (await store.ensureAccount(m.id)) }, error: null });
  });

  // Põe um lojista que já existe (com chaves, webhooks, cobranças e saldo) como caixinha desta conta.
  // Nada do lojista muda além da conta. Atenção: quem entra no app por esse lojista passa a ver todas as caixinhas da conta.
  app.post('/accounts/:id/caixinhas', async c => {
    const a = await store.getAccount(c.req.param('id'));
    if (!a) return c.json({ data: null, error: 'Conta não encontrada' }, 404);
    const b = z.object({ merchantId: z.string().min(4) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return c.json({ data: null, error: 'Envie { "merchantId": "mer_..." }' }, 400);
    const m = await store.getMerchant(b.data.merchantId);
    if (!m) return c.json({ data: null, error: 'Lojista não encontrado' }, 404);
    try { await store.moveMerchantToAccount(m.id, a.id); }
    catch (e) {
      if (e instanceof CaixinhaError && e.code === 'limite') return c.json({ data: null, error: `Esta conta já tem ${MAX_CAIXINHAS} caixinhas (limite)` }, 409);
      throw e;
    }
    const list = await store.listCaixinhas(a.id);
    return c.json({ data: { accountId: a.id, caixinhas: list.map(x => ({ id: x.id, name: x.name })) }, error: null });
  });

  return app;
}
