// App do lojista: /app (PWA) e /app/api (sessão por cookie).
// As operações de cobrança, link, webhook e saldo não têm regra própria aqui: cada uma vira uma requisição
// interna às rotas /v1 e /v2 da própria API, autenticada pela sessão (APP_SESSION no env do Hono), então valem
// as mesmas validações, o mesmo modo (teste) e o mesmo limite de requisições por lojista.
import type { Context, Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  APP_SESSION, SESSION_COOKIE, SESSION_TTL_MS, attemptLimiter, dummyVerify, hashPassword, newSessionToken, sameToken, sessionId, verifyPassword,
} from './auth.js';
import { appCss, appHtml, appIcon, appIconNames, appJs, appManifest, serviceWorker } from './app-ui.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId, rand, type Mode } from './ids.js';
import type { AppSession, Store } from './store.js';
import { isTaxId } from './validate.js';
import { WEBHOOK_EVENTS } from './webhooks.js';

interface Deps { store: Store }
type S = { session: AppSession };

const digits = (s: string) => s.replace(/\D/g, '');
const MAX_ACTIVE_KEYS = 20;

export function mountWebApp(app: Hono<any>, d: Deps) {
  const { store } = d;
  const loginByEmail = attemptLimiter(5, 15 * 60_000);   // 5 erros por e-mail em 15 min
  const loginByIp = attemptLimiter(30, 15 * 60_000);     // 30 tentativas por IP em 15 min
  const signupByIp = attemptLimiter(10, 60 * 60_000);    // 10 cadastros por IP por hora

  const ipOf = (c: Context) => (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim() || c.req.header('x-real-ip') || 'local';
  const err = (c: Context, status: number, error: string, headers: Record<string, string> = {}) =>
    c.json({ data: null, error }, status as any, headers);
  const okj = (c: Context, data: unknown, status = 200) => c.json({ data, error: null }, status as any);

  /** Origem da requisição precisa ser a própria API (proteção extra contra CSRF, junto com SameSite e o token). */
  const sameOrigin = (c: Context) => {
    const origin = c.req.header('Origin');
    if (!origin) return true;
    try {
      const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host;
      return new URL(origin).host === host;
    } catch { return false; }
  };

  const readBody = async <T extends z.ZodTypeAny>(c: Context, schema: T): Promise<{ ok: true; data: z.infer<T> } | { ok: false; error: string }> => {
    const r = schema.safeParse(await c.req.json().catch(() => ({})));
    if (r.success) return { ok: true, data: r.data };
    return { ok: false, error: r.error.issues.map(i => i.message).join(' ') };
  };

  /** chamada interna à API, como o próprio lojista */
  const call = async (s: AppSession, method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    }, { [APP_SESSION]: { merchantId: s.merchantId, mode: s.mode } });
    const j: any = await res.json().catch(() => null);
    return { status: res.status, data: j?.data ?? null, error: (j?.error as string | null) ?? (res.ok ? null : 'Erro inesperado'), raw: j };
  };
  const relay = (c: Context, r: { status: number; data: unknown; error: string | null }) =>
    r.error ? err(c, r.status >= 400 ? r.status : 400, translate(r.error)) : okj(c, r.data, r.status);

  async function startSession(c: Context, userId: string, merchantId: string) {
    const token = newSessionToken();
    const s: AppSession = {
      id: sessionId(token), userId, merchantId, mode: 'test', csrf: rand(32),
      userAgent: (c.req.header('user-agent') ?? '').slice(0, 300) || null, expiresAt: new Date(Date.now() + SESSION_TTL_MS), createdAt: new Date(),
    };
    await store.createSession(s);
    setCookie(c, SESSION_COOKIE, token, { path: '/', httpOnly: true, secure: true, sameSite: 'Strict', maxAge: Math.floor(SESSION_TTL_MS / 1000) });
    return s;
  }

  // ---------- Página, manifest e service worker ----------
  const immutable = (c: Context) => (c.req.query('v') ? 'public, max-age=31536000, immutable' : 'no-cache');
  app.get('/app', c => c.html(appHtml(), 200, { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }));
  app.get('/app/', c => c.redirect('/app'));
  app.get('/app/manifest.webmanifest', c => c.json(appManifest(), 200, { 'Content-Type': 'application/manifest+json' }));
  app.get('/app/app.css', c => c.body(appCss(), 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': immutable(c) }));
  app.get('/app/app.js', c => c.body(appJs(), 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': immutable(c) }));
  for (const name of appIconNames) {
    app.get(`/app/icons/${name}`, c => c.body(appIcon(name)!, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }));
  }
  app.get('/app/sw.js', c => c.body(serviceWorker(), 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/app' }));

  // ---------- Cadastro, entrada e saída ----------
  const signupSchema = z.object({
    name: z.string({ required_error: 'Informe o nome da loja.' }).trim().min(2, 'O nome da loja precisa de pelo menos 2 letras.').max(120, 'Nome da loja muito longo.'),
    email: z.string({ required_error: 'Informe o e-mail.' }).trim().toLowerCase().email('E-mail inválido.').max(200),
    password: z.string({ required_error: 'Crie uma senha.' }).min(8, 'A senha precisa de pelo menos 8 caracteres.').max(200, 'Senha muito longa.'),
    taxId: z.string({ required_error: 'Informe o CPF ou CNPJ.' }).refine(isTaxId, 'CPF ou CNPJ inválido.'),
  });

  app.post('/app/api/signup', async c => {
    if (!sameOrigin(c)) return err(c, 403, 'Origem não permitida.');
    const ip = ipOf(c);
    const wait = signupByIp.blocked(ip);
    if (wait) return err(c, 429, 'Muitos cadastros a partir desta rede. Tente de novo mais tarde.', { 'Retry-After': String(wait) });
    const b = await readBody(c, signupSchema);
    if (!b.ok) return err(c, 400, b.error);
    signupByIp.hit(ip);
    if (await store.findUserByEmail(b.data.email)) return err(c, 409, 'Já existe uma conta com este e-mail. Entre com sua senha.');
    const merchantId = newId('mer');
    const passwordHash = await hashPassword(b.data.password);
    await store.createMerchant({ id: merchantId, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret() });
    const userId = newId('usr');
    try {
      await store.createUser({ id: userId, merchantId, email: b.data.email, passwordHash, taxId: digits(b.data.taxId), createdAt: new Date(), lastLoginAt: null });
    } catch (e) {
      if ((e as any)?.code === '23505') return err(c, 409, 'Já existe uma conta com este e-mail. Entre com sua senha.');
      throw e;
    }
    const s = await startSession(c, userId, merchantId);
    return okj(c, { merchant: { id: merchantId, name: b.data.name }, csrf: s.csrf }, 201);
  });

  const loginSchema = z.object({
    email: z.string({ required_error: 'Informe o e-mail.' }).trim().toLowerCase().email('E-mail inválido.').max(200),
    password: z.string({ required_error: 'Informe a senha.' }).min(1, 'Informe a senha.').max(200),
  });
  app.post('/app/api/login', async c => {
    if (!sameOrigin(c)) return err(c, 403, 'Origem não permitida.');
    const b = await readBody(c, loginSchema);
    if (!b.ok) return err(c, 400, b.error);
    const ip = ipOf(c), email = b.data.email;
    const wait = Math.max(loginByIp.blocked(ip), loginByEmail.blocked(email));
    if (wait) return err(c, 429, `Muitas tentativas. Aguarde ${Math.ceil(wait / 60)} min e tente de novo.`, { 'Retry-After': String(wait) });
    loginByIp.hit(ip);
    const u = await store.findUserByEmail(email);
    const good = u ? await verifyPassword(b.data.password, u.passwordHash) : (await dummyVerify(b.data.password), false);
    if (!u || !good) { loginByEmail.hit(email); return err(c, 401, 'E-mail ou senha incorretos.'); }
    loginByEmail.reset(email);
    await store.touchUserLogin(u.id);
    const s = await startSession(c, u.id, u.merchantId);
    const m = await store.getMerchant(u.merchantId);
    return okj(c, { merchant: { id: u.merchantId, name: m?.name ?? '' }, csrf: s.csrf });
  });

  // ---------- Sessão obrigatória daqui em diante ----------
  app.use('/app/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/app/api/login' || p === '/app/api/signup') return next();
    const token = getCookie(c, SESSION_COOKIE);
    const s = token ? await store.getSession(sessionId(token)) : null;
    if (!s) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (!sameOrigin(c)) return err(c, 403, 'Origem não permitida.');
      if (!sameToken(c.req.header('X-CSRF-Token') ?? '', s.csrf)) return err(c, 403, 'Sessão inválida para esta ação. Recarregue a página.');
    }
    (c as Context<{ Variables: S }>).set('session', s);
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const sess = (c: Context) => (c as Context<{ Variables: S }>).get('session');

  app.post('/app/api/logout', async c => {
    await store.deleteSession(sess(c).id);
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
    return okj(c, { ok: true });
  });

  app.get('/app/api/me', async c => {
    const s = sess(c);
    const [u, m] = await Promise.all([store.getUser(s.userId), store.getMerchant(s.merchantId)]);
    if (!u || !m) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    return okj(c, {
      csrf: s.csrf, mode: s.mode,
      merchant: { id: m.id, name: m.name, taxId: u.taxId, liveEnabled: false },
      user: { id: u.id, email: u.email, createdAt: u.createdAt.toISOString() },
    });
  });

  app.post('/app/api/account', async c => {
    const b = await readBody(c, z.object({ name: z.string().trim().min(2, 'O nome da loja precisa de pelo menos 2 letras.').max(120, 'Nome da loja muito longo.') }));
    if (!b.ok) return err(c, 400, b.error);
    await store.updateMerchantName(sess(c).merchantId, b.data.name);
    return okj(c, { name: b.data.name });
  });

  // ---------- Saldo (mesma conta do GET /v1/merchant/balance) ----------
  app.get('/app/api/balance', async c => relay(c, await call(sess(c), 'GET', '/v1/merchant/balance')));

  // ---------- Cobranças ----------
  app.get('/app/api/charges', async c => {
    const s = sess(c);
    const [pix, bol] = await Promise.all([call(s, 'GET', '/v1/pix/charges?limit=50'), call(s, 'GET', '/v1/boletos?limit=50')]);
    if (pix.error) return relay(c, pix);
    if (bol.error) return relay(c, bol);
    const all = [...(pix.data as any[]), ...(bol.data as any[])]
      .map(({ brCodeBase64: _q, ...x }) => x)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return okj(c, all);
  });
  /** rota da v1 para a cobrança (Pix ou boleto), só se ela for desta loja */
  const chargePath = async (s: AppSession, id: string) => {
    const ch = await store.getCharge(id, s.merchantId);
    return !ch ? null : ch.kind === 'boleto' ? '/v1/boletos/' : '/v1/pix/charges/';
  };
  app.get('/app/api/charges/:id', async c => {
    const id = c.req.param('id'), base = await chargePath(sess(c), id);
    if (!base) return err(c, 404, 'Cobrança não encontrada.');
    return relay(c, await call(sess(c), 'GET', base + encodeURIComponent(id)));
  });
  for (const action of ['cancel', 'simulate-payment'] as const) {
    app.post(`/app/api/charges/:id/${action}`, async c => {
      const id = c.req.param('id'), base = await chargePath(sess(c), id);
      if (!base) return err(c, 404, 'Cobrança não encontrada.');
      return relay(c, await call(sess(c), 'POST', `${base}${encodeURIComponent(id)}/${action}`));
    });
  }
  app.post('/app/api/charges/:id/refund', async c =>
    relay(c, await call(sess(c), 'POST', '/v2/transparents/refund', { id: c.req.param('id'), reason: 'Reembolso pelo app' })));

  // Cria pelo checkout transparente da v2 (assim os webhooks cadastrados no app recebem transparent.completed)
  const chargeSchema = z.object({
    method: z.enum(['PIX', 'BOLETO']),
    amount: z.number({ invalid_type_error: 'Informe o valor.' }).int().min(1, 'Informe o valor.').max(100_000_000, 'Valor acima do limite.'),
    description: z.string().trim().max(140).optional(),
    customer: z.object({
      name: z.string().trim().max(200).optional(), taxId: z.string().max(30).optional(), email: z.string().trim().max(200).optional(),
    }).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    expiresIn: z.number().int().optional(),
  });
  app.post('/app/api/charges', async c => {
    const b = await readBody(c, chargeSchema);
    if (!b.ok) return err(c, 400, b.error);
    const { method, amount, description, dueDate, expiresIn } = b.data;
    const cu = b.data.customer;
    const hasCustomer = !!(cu?.name || cu?.taxId || cu?.email);
    if (method === 'BOLETO' && (!cu?.name || !cu?.taxId)) return err(c, 400, 'Boleto precisa do nome e do CPF ou CNPJ de quem vai pagar.');
    if (hasCustomer && (!cu?.name || !cu?.taxId)) return err(c, 400, 'Para identificar o pagador, informe nome e CPF ou CNPJ. Ou deixe os dois em branco.');
    if (cu?.taxId && !isTaxId(cu.taxId)) return err(c, 400, 'CPF ou CNPJ do pagador inválido.');
    const customer = hasCustomer ? { name: cu!.name!, taxId: digits(cu!.taxId!), ...(cu!.email ? { email: cu!.email } : {}) } : undefined;
    const s = sess(c);
    const r = await call(s, 'POST', '/v2/transparents/create', {
      method, data: { amount, ...(description ? { description } : {}), ...(customer ? { customer } : {}), ...(method === 'BOLETO' && dueDate ? { dueDate } : {}), ...(method === 'PIX' && expiresIn ? { expiresIn } : {}) },
    });
    if (r.error) return relay(c, r);
    // devolve no formato da v1 (o mesmo da lista e do detalhe)
    const id = (r.data as any).id as string;
    const base = await chargePath(s, id);
    return relay(c, { ...(await call(s, 'GET', base! + encodeURIComponent(id))), status: 201 });
  });

  // ---------- Links de pagamento (produto + link da v2) ----------
  app.get('/app/api/links', async c => {
    const s = sess(c);
    const [links, products] = await Promise.all([call(s, 'GET', '/v2/payment-links/list?limit=100'), call(s, 'GET', '/v2/products/list?limit=100')]);
    if (links.error) return relay(c, links);
    const names = new Map(((products.data as any[]) ?? []).map(p => [p.id, p.name]));
    return okj(c, (links.data as any[]).map(l => ({
      id: l.id, url: l.url, amount: l.amount, status: l.status, methods: l.methods, createdAt: l.createdAt,
      name: l.items.map((i: any) => names.get(i.id)).filter(Boolean).join(', ') || 'Link de pagamento',
    })));
  });
  app.post('/app/api/links', async c => {
    const b = await readBody(c, z.object({
      name: z.string().trim().min(1, 'Dê um nome ao link.').max(200),
      amount: z.number({ invalid_type_error: 'Informe o valor.' }).int().min(100, 'O valor mínimo é R$ 1,00.').max(100_000_000, 'Valor acima do limite.'),
      boleto: z.boolean().default(false),
    }));
    if (!b.ok) return err(c, 400, b.error);
    const s = sess(c);
    const p = await call(s, 'POST', '/v2/products/create', { externalId: `app_${rand(16)}`, name: b.data.name, price: b.data.amount });
    if (p.error) return relay(c, p);
    const l = await call(s, 'POST', '/v2/payment-links/create', { items: [{ id: (p.data as any).id, quantity: 1 }], methods: b.data.boleto ? ['PIX', 'BOLETO'] : ['PIX'] });
    if (l.error) return relay(c, l);
    const v = l.data as any;
    return okj(c, { id: v.id, url: v.url, amount: v.amount, status: v.status, methods: v.methods, createdAt: v.createdAt, name: b.data.name }, 201);
  });

  // ---------- Chaves de API (teste: self-service; produção: só após aprovação) ----------
  const keyView = (k: Awaited<ReturnType<Store['listApiKeys']>>[number]) => ({
    id: k.id, mode: k.mode, prefix: k.prefix, label: k.label, fullAccess: k.permissions == null,
    createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null, revokedAt: k.revokedAt?.toISOString() ?? null,
  });
  app.get('/app/api/keys', async c => okj(c, (await store.listApiKeys(sess(c).merchantId)).map(keyView)));
  app.post('/app/api/keys', async c => {
    const b = await readBody(c, z.object({ label: z.string().trim().max(60, 'Nome muito longo.').optional(), mode: z.enum(['test', 'live']).default('test') }));
    if (!b.ok) return err(c, 400, b.error);
    if (b.data.mode === 'live') return err(c, 403, 'Chaves de produção são liberadas após a aprovação da conta.');
    const s = sess(c);
    const active = (await store.listApiKeys(s.merchantId)).filter(k => !k.revokedAt).length;
    if (active >= MAX_ACTIVE_KEYS) return err(c, 400, `Limite de ${MAX_ACTIVE_KEYS} chaves ativas. Revogue uma antes de criar outra.`);
    const mode: Mode = 'test';
    const key = generateApiKey(mode);
    const id = newId('key');
    await store.createApiKey({ id, merchantId: s.merchantId, mode, hash: hashKey(key), prefix: key.slice(0, 12), permissions: null, label: b.data.label || null });
    const info = (await store.listApiKeys(s.merchantId)).find(k => k.id === id)!;
    return okj(c, { ...keyView(info), key }, 201);
  });
  app.post('/app/api/keys/:id/revoke', async c => {
    const done = await store.revokeApiKey(sess(c).merchantId, c.req.param('id'));
    if (!done) return err(c, 404, 'Chave não encontrada ou já revogada.');
    return okj(c, { revoked: true });
  });

  // ---------- Webhooks (v2) ----------
  app.get('/app/api/webhooks', async c => relay(c, await call(sess(c), 'GET', '/v2/webhooks/list?limit=100')));
  app.get('/app/api/webhook-events', c => okj(c, WEBHOOK_EVENTS));
  app.post('/app/api/webhooks', async c => {
    const b = await c.req.json().catch(() => ({}));
    return relay(c, await call(sess(c), 'POST', '/v2/webhooks/create', b));
  });
  app.post('/app/api/webhooks/:id/delete', async c => {
    const r = await call(sess(c), 'POST', '/v2/webhooks/delete', { id: c.req.param('id') });
    return r.raw?.success ? okj(c, { deleted: true }) : relay(c, r);
  });

  app.all('/app/api/*', c => err(c, 404, 'Rota não encontrada.'));
}

/** Mensagens da v2 vêm em inglês em alguns casos; o app mostra em português. */
function translate(msg: string): string {
  const map: [RegExp, string][] = [
    [/amount must be at least 100/i, 'O valor mínimo do Pix é R$ 1,00.'],
    [/Invalid taxId/i, 'CPF ou CNPJ inválido.'],
    [/BOLETO is not available/i, 'Boleto ainda não está disponível nesta conta.'],
    [/A webhook with this configuration already exists/i, 'Já existe um webhook com este endereço e estes eventos.'],
    [/Webhook secret must be at least/i, 'O segredo precisa de pelo menos 32 caracteres.'],
    [/Webhook not found/i, 'Webhook não encontrado.'],
    [/Too many requests/i, 'Muitas requisições. Tente de novo em instantes.'],
    [/expiresIn must be at least/i, 'O Pix precisa valer por pelo menos 5 minutos.'],
    [/Property 'name' is missing/i, 'Dê um nome ao webhook.'],
    [/Property 'endpoint' is missing/i, 'Informe a URL do webhook.'],
    [/Property 'events' is missing|events: Array must contain at least/i, 'Escolha pelo menos um evento.'],
  ];
  for (const [re, pt] of map) if (re.test(msg)) return pt;
  return msg;
}
