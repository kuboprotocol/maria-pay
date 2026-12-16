// App do lojista: /app (PWA) e /app/api (sessão por cookie).
// As operações de cobrança, link, webhook e saldo não têm regra própria aqui: cada uma vira uma requisição
// interna às rotas /v1 e /v2 da própria API, autenticada pela sessão (APP_SESSION no env do Hono), então valem
// as mesmas validações, o mesmo modo (teste) e o mesmo limite de requisições por lojista.
import { effectiveTier, feeFor, tierOrDefault } from './fees.js';
import { PLAN_NAME, planChargeMeta, planConfig, planStatus, type PlanConfig } from './plan.js';
import type { Context, Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  APP_SESSION, SESSION_COOKIE, SESSION_TTL_MS, attemptLimiter, dummyVerify, hashPassword, newSessionToken, sameToken, sessionId, verifyPassword,
} from './auth.js';
import { consentFromHeaders, type Pixel } from './vertal-pixel.js';
import { appCss, appHtml, appIcon, appIconNames, appJs, appManifest, serviceWorker } from './app-ui.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId, rand, type Mode } from './ids.js';
import type { AppSession, MerchantUser, Store } from './store.js';
import { config } from './config.js';
import {
  JwksCache, OAuthError, PROVIDER_IDS, authorizationUrl, exchangeCode, providersFromEnv, randomToken, s256,
  type OAuthIdentity, type OAuthProvider, type ProviderId,
} from './oauth.js';
import { isTaxId } from './validate.js';
import { BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE } from './boleto.js';
import { WEBHOOK_EVENTS } from './webhooks.js';
import type { PixRouter } from './pix-router/router.js';

interface Deps {
  store: Store;
  /** provedores de login (padrão: do ambiente). Os testes passam provedores falsos. */
  oauthProviders?: Partial<Record<ProviderId, OAuthProvider>>;
  /** fetch usado para falar com os provedores (os testes passam um falso) */
  oauthFetch?: typeof fetch;
  /** pixel da Vertal (desligado por padrão) */
  pixel?: Pixel;
  /** roteador Pix (InfinitePay + Woovi): Pix real criado pelo painel nas lojas aprovadas. null/ausente = painel só em teste */
  pixRouter?: PixRouter | null;
  /** Plano R$ 50 (src/plan.ts). Padrão: do ambiente. */
  plan?: PlanConfig;
}
/** Pix real (produção) criado pelo painel: mínimo R$ 2,00 (decisão do dono, 03/12/2026) */
export const LIVE_PIX_MIN_CENTS = 200;
export const LIVE_PIX_MIN_MESSAGE = 'Pix real a partir de R$ 2,00';
/** Pix real do painel vale 24 h (o link da InfinitePay sem API key não expira; 24 h dá tempo ao comprador) */
const LIVE_PIX_EXPIRES_S = 24 * 3600;
/** cabeçalho que o painel manda para operar em produção (só vale para loja aprovada) */
export const MODE_HEADER = 'X-MP-Mode';
type S = { session: AppSession };

const digits = (s: string) => s.replace(/\D/g, '');
const MAX_ACTIVE_KEYS = 20;
const OAUTH_COOKIE = '__Host-mp_oauth';
const OAUTH_TTL_S = 10 * 60;            // 10 min para concluir a entrada no provedor
const HANDOFF_TTL_MS = 2 * 60_000;      // 2 min para o app Android trocar o código pela sessão
/** esquema do app Android (AndroidManifest.xml) */
export const ANDROID_SCHEME = 'com.vertal.mariapay';
const OAUTH_ERRORS: Record<string, string> = {
  indisponivel: 'Esta forma de entrada ainda não está disponível.',
  cancelado: 'Entrada cancelada.',
  expirado: 'A tentativa de entrada expirou. Tente de novo.',
  email_nao_verificado: 'Esse e-mail ainda não foi confirmado no provedor. Confirme o e-mail lá ou entre com e-mail e senha.',
  email_em_uso: 'Já existe uma conta com este e-mail. Entre com e-mail e senha (ou Google) e conecte o GitMoon em Conta.',
  ja_ligado: 'Essa conta já está ligada a outra loja da Dona Maria Pay.',
  falhou: 'Não foi possível concluir a entrada. Tente de novo.',
};

export function mountWebApp(app: Hono<any>, d: Deps) {
  const { store } = d;
  const pixel = d.pixel;
  const plan = d.plan ?? planConfig();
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
  const call = (s: AppSession, method: 'GET' | 'POST', path: string, body?: unknown) => callAs({ merchantId: s.merchantId, mode: s.mode }, method, path, body);
  /** chamada interna à API como outra conta (a que recebe as mensalidades do Plano R$ 50) */
  const callAs = async (who: { merchantId: string; mode: Mode }, method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    }, { [APP_SESSION]: { merchantId: who.merchantId, mode: who.mode } });
    const j: any = await res.json().catch(() => null);
    return { status: res.status, data: j?.data ?? null, error: (j?.error as string | null) ?? (res.ok ? null : 'Erro inesperado'), raw: j };
  };
  const relay = (c: Context, r: { status: number; data: unknown; error: string | null }) =>
    r.error ? err(c, r.status >= 400 ? r.status : 400, translate(r.error)) : okj(c, r.data, r.status);

  async function startSession(c: Context, userId: string, merchantId: string, kind: 'login' | 'signup' = 'login') {
    const token = newSessionToken();
    const s: AppSession = {
      id: sessionId(token), userId, merchantId, mode: 'test', csrf: rand(32),
      userAgent: (c.req.header('user-agent') ?? '').slice(0, 300) || null, expiresAt: new Date(Date.now() + SESSION_TTL_MS), createdAt: new Date(),
    };
    await store.createSession(s);
    // Pixel (desligado por padrão): Login (custom) ou CompleteRegistration; id do lojista só em sha256.
    pixel?.track(kind === 'signup' ? 'CompleteRegistration' : 'Login', { merchantId, eventId: kind === 'signup' ? `signup_${pixel.externalId(merchantId).slice(0, 24)}` : `login_${rand(24)}`, consent: consentFromHeaders(c.req.header('cookie'), c.req.header('sec-gpc')) });
    setCookie(c, SESSION_COOKIE, token, { path: '/', httpOnly: true, secure: true, sameSite: 'Strict', maxAge: Math.floor(SESSION_TTL_MS / 1000) });
    return s;
  }

  // vertal.js antes de </body> quando o pixel está ligado (senão o HTML sai igual)
  const withPixel = (html: string) => (pixel?.on ? html.replace('</body>', `${pixel.snippet()}</body>`) : html);

  // ---------- Página, manifest e service worker ----------
  const immutable = (c: Context) => (c.req.query('v') ? 'public, max-age=31536000, immutable' : 'no-cache');
  app.get('/app', c => c.html(withPixel(appHtml()), 200, { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }));
  app.get('/app/', c => c.redirect('/app'));
  app.get('/app/privacidade', c => c.html(withPixel(PRIVACY_HTML), 200, { 'Cache-Control': 'no-cache', 'Referrer-Policy': 'same-origin' }));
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
    // cadastro aberto pelo app = desenvolvedor com a própria API key: faixa 'developer' (50% off na parte Vertal, fees.ts)
    await store.createMerchant({ id: merchantId, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier: 'developer' });
    const userId = newId('usr');
    try {
      await store.createUser({ id: userId, merchantId, email: b.data.email, passwordHash, taxId: digits(b.data.taxId), createdAt: new Date(), lastLoginAt: null });
    } catch (e) {
      if ((e as any)?.code === '23505') return err(c, 409, 'Já existe uma conta com este e-mail. Entre com sua senha.');
      throw e;
    }
    const s = await startSession(c, userId, merchantId, 'signup');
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
    const good = u?.passwordHash ? await verifyPassword(b.data.password, u.passwordHash) : (await dummyVerify(b.data.password), false);
    if (u && !u.passwordHash) {
      loginByEmail.hit(email);
      const via = (await store.listIdentities(u.id)).map(i => (i.provider === 'gitmoon' ? 'GitMoon' : 'Google'));
      return err(c, 401, `Esta conta entra com ${[...new Set(via)].join(' ou ') || 'Google ou GitMoon'}. Use o botão acima.`);
    }
    if (!u || !good) { loginByEmail.hit(email); return err(c, 401, 'E-mail ou senha incorretos.'); }
    loginByEmail.reset(email);
    await store.touchUserLogin(u.id);
    const s = await startSession(c, u.id, u.merchantId);
    const m = await store.getMerchant(u.merchantId);
    return okj(c, { merchant: { id: u.merchantId, name: m?.name ?? '' }, csrf: s.csrf });
  });

  // ---------- Entrar com Google / GitMoon (OpenID Connect + PKCE) ----------
  const providers: Partial<Record<ProviderId, OAuthProvider>> = d.oauthProviders ?? providersFromEnv();
  const oauthFetch = d.oauthFetch ?? fetch;
  const jwks = new JwksCache();
  const oauthByIp = attemptLimiter(40, 15 * 60_000);
  const trimUrl = (v: string) => v.trim().replace(/\/+$/, '');
  const requestOrigin = (c: Context) => {
    const u = new URL(c.req.url);
    const proto = c.req.header('x-forwarded-proto') ?? u.protocol.replace(':', '');
    return `${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host') ?? u.host}`;
  };
  /**
   * Endereço do app usado no redirect_uri do OAuth. O cookie do fluxo é do host onde o login começou,
   * então quando o pedido chega por um dos domínios conhecidos (MARIAPAY_APP_URLS, separados por vírgula)
   * o callback volta para esse mesmo domínio. Senão vale o endereço fixo (MARIAPAY_APP_URL ou PUBLIC_URL).
   */
  const appBase = (c: Context) => {
    const known = (process.env.MARIAPAY_APP_URLS ?? '').split(',').map(trimUrl).filter(Boolean);
    if (known.length) {
      const here = requestOrigin(c).toLowerCase();
      const hit = known.find(k => k.toLowerCase() === here);
      if (hit) return hit;
    }
    const fixed = trimUrl(process.env.MARIAPAY_APP_URL || config.publicUrl || '');
    if (fixed) return fixed;
    return requestOrigin(c);
  };
  const redirectUri = (c: Context, p: ProviderId) => `${appBase(c)}/app/auth/${p}/callback`;
  const isProvider = (v: string): v is ProviderId => (PROVIDER_IDS as string[]).includes(v);
  type FlowState = { p: ProviderId; s: string; v: string; n: string; pl: 'web' | 'android'; cc?: string; u?: string; t: number };
  const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

  /** página mínima no visual da Dona Maria que leva de volta ao app (web: /app; Android: abre o app) */
  const bridgePage = (c: Context, opts: { href: string; intent?: string; title: string; text: string }) => {
    const e = (v: string) => v.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
    const go = opts.intent ?? opts.href;
    return c.html(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dona Maria Pay</title><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${e(opts.href)}">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F7F1E8;color:#2B1D17;font:16px/1.5 system-ui,sans-serif;padding:24px;text-align:center}
h1{font:600 26px/1.2 Georgia,serif;margin:16px 0 8px}p{color:#6B5A50;margin:0 0 22px}img{border-radius:50%}
a{display:inline-block;background:#B4532A;color:#fff;text-decoration:none;font-weight:600;border-radius:14px;padding:14px 22px}</style></head>
<body><main><img src="/app/icons/badge-256.png" alt="" width="80" height="80"><h1>${e(opts.title)}</h1><p>${e(opts.text)}</p><a href="${e(go)}">Voltar para a Dona Maria Pay</a></main>
<script>setTimeout(function(){location.replace(${JSON.stringify(go)})},50)</script></body></html>`, 200, noStore);
  };

  const androidUrl = (q: Record<string, string>) => {
    const qs = new URLSearchParams(q).toString();
    return {
      href: `${ANDROID_SCHEME}://auth/callback?${qs}`,
      intent: `intent://auth/callback?${qs}#Intent;scheme=${ANDROID_SCHEME};package=${ANDROID_SCHEME};end`,
    };
  };
  const failFlow = (c: Context, pl: 'web' | 'android', code: string) => {
    const msg = OAUTH_ERRORS[code] ?? OAUTH_ERRORS.falhou;
    if (pl === 'android') return bridgePage(c, { ...androidUrl({ erro: code }), title: 'Não deu certo', text: msg });
    return bridgePage(c, { href: `/app?erro=${encodeURIComponent(code)}`, title: 'Não deu certo', text: msg });
  };

  app.get('/app/api/oauth/providers', c =>
    okj(c, PROVIDER_IDS.filter(p => providers[p]).map(p => ({ id: p, label: providers[p]!.label }))));

  app.get('/app/auth/:provider/start', async c => {
    const id = c.req.param('provider');
    const pl = c.req.query('platform') === 'android' ? 'android' : 'web';
    if (!isProvider(id) || !providers[id]) return failFlow(c, pl, 'indisponivel');
    const p = providers[id]!;
    const cc = c.req.query('cc');
    if (pl === 'android' && !(cc && /^[\w-]{43}$/.test(cc))) return failFlow(c, pl, 'falhou');
    // "Conectar" a partir da Conta: só com sessão válida (o cookie Strict não vem de outro site)
    let linkUser: string | undefined;
    if (c.req.query('link') === '1') {
      const token = getCookie(c, SESSION_COOKIE);
      const s = token ? await store.getSession(sessionId(token)) : null;
      if (!s) return failFlow(c, pl, 'expirado');
      linkUser = s.userId;
    }
    const st: FlowState = { p: id, s: randomToken(), v: randomToken(48), n: randomToken(), pl, ...(pl === 'android' ? { cc } : {}), ...(linkUser ? { u: linkUser } : {}), t: Date.now() };
    // Lax: o cookie precisa voltar na navegação do provedor para o callback (GET vindo de outro site)
    setCookie(c, OAUTH_COOKIE, Buffer.from(JSON.stringify(st)).toString('base64url'), { path: '/', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: OAUTH_TTL_S });
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
    return c.redirect(authorizationUrl(p, { redirectUri: redirectUri(c, id), state: st.s, nonce: st.n, verifier: st.v }), 302);
  });

  app.get('/app/auth/:provider/callback', async c => {
    const id = c.req.param('provider');
    const raw = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: '/', secure: true });
    let st: FlowState | null = null;
    try { st = raw ? JSON.parse(Buffer.from(raw, 'base64url').toString()) : null; } catch { st = null; }
    const pl = st?.pl === 'android' ? 'android' : 'web';
    const ip = ipOf(c);
    if (oauthByIp.blocked(ip)) return failFlow(c, pl, 'falhou');
    oauthByIp.hit(ip);
    if (!isProvider(id) || !providers[id]) return failFlow(c, pl, 'indisponivel');
    if (c.req.query('error')) return failFlow(c, pl, c.req.query('error') === 'access_denied' ? 'cancelado' : 'falhou');
    const state = c.req.query('state') ?? '', code = c.req.query('code') ?? '';
    if (!st || st.p !== id || Date.now() - st.t > OAUTH_TTL_S * 1000) return failFlow(c, pl, 'expirado');
    if (!state || !sameToken(state, st.s) || !code) return failFlow(c, pl, 'expirado');
    const p = providers[id]!;
    let ident: OAuthIdentity;
    try {
      ident = await exchangeCode(p, { code, redirectUri: redirectUri(c, id), verifier: st.v, nonce: st.n }, oauthFetch, jwks);
    } catch (e) {
      if (!(e instanceof OAuthError)) console.error('[oauth] erro inesperado', e);
      return failFlow(c, pl, 'falhou');
    }
    const r = await resolveIdentity(c, p, ident, st.u);
    if ('error' in r) return failFlow(c, pl, r.error);
    if (pl === 'android') {
      const handoff = randomToken(32);
      await store.createHandoff({ id: s256(handoff), userId: r.user.id, merchantId: r.user.merchantId, challenge: st.cc!, expiresAt: new Date(Date.now() + HANDOFF_TTL_MS) });
      return bridgePage(c, { ...androidUrl({ code: handoff }), title: 'Pronto!', text: 'Voltando para o app Dona Maria Pay…' });
    }
    await startSession(c, r.user.id, r.user.merchantId);
    // página do próprio site (e não um 302): assim a navegação até /app já é "same-site" e leva o cookie Strict
    return bridgePage(c, { href: st.u ? '/app#/conta' : '/app#/inicio', title: 'Pronto!', text: 'Abrindo a Dona Maria Pay…' });
  });

  /** Acha (ou cria) o usuário do app para a identidade do provedor. */
  async function resolveIdentity(c: Context, p: OAuthProvider, ident: OAuthIdentity, linkUserId?: string): Promise<{ user: MerchantUser } | { error: string }> {
    const known = await store.findIdentity(ident.provider, ident.subject);
    if (known) {
      if (linkUserId && known.userId !== linkUserId) return { error: 'ja_ligado' };
      const u = await store.getUser(known.userId);
      if (!u) return { error: 'falhou' };
      await Promise.all([store.touchIdentity(known.id), store.touchUserLogin(u.id)]);
      return { user: u };
    }
    const link = async (u: MerchantUser): Promise<{ user: MerchantUser } | { error: string }> => {
      try {
        await store.createIdentity({ id: newId('idn'), userId: u.id, provider: ident.provider, subject: ident.subject, email: ident.email, createdAt: new Date(), lastLoginAt: new Date() });
      } catch (e) { if ((e as any)?.code === '23505') return { error: 'ja_ligado' }; throw e; }
      await store.touchUserLogin(u.id);
      return { user: u };
    };
    // Conectar a partir da Conta: liga ao usuário da sessão, qualquer que seja o e-mail do provedor
    if (linkUserId) {
      const u = await store.getUser(linkUserId);
      return u ? link(u) : { error: 'expirado' };
    }
    if (!ident.email) return { error: 'email_nao_verificado' };
    const existing = await store.findUserByEmail(ident.email);
    if (existing) {
      // só entra numa conta existente se o provedor confirma a posse do e-mail
      if (p.trustEmail && ident.emailVerified) return link(existing);
      return { error: p.trustEmail ? 'email_nao_verificado' : 'email_em_uso' };
    }
    if (p.trustEmail && !ident.emailVerified) return { error: 'email_nao_verificado' };
    // conta nova, no modo de teste; nome da loja = nome da pessoa (dá para trocar em Conta)
    const ip = ipOf(c);
    if (signupByIp.blocked(ip)) return { error: 'falhou' };
    signupByIp.hit(ip);
    const base = ident.name && ident.name.length >= 2 ? ident.name : ident.email.split('@')[0];
    const name = (base.length >= 2 ? base : 'Minha loja').slice(0, 120);
    const merchantId = newId('mer');
    await store.createMerchant({ id: merchantId, name, webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier: 'developer' });
    const user: MerchantUser = { id: newId('usr'), merchantId, email: ident.email, passwordHash: null, taxId: null, createdAt: new Date(), lastLoginAt: new Date() };
    try { await store.createUser(user); }
    catch (e) { if ((e as any)?.code === '23505') return { error: 'email_em_uso' }; throw e; }
    pixel?.track('CompleteRegistration', { merchantId, eventId: `signup_${pixel.externalId(merchantId).slice(0, 24)}`, contentType: 'oauth', consent: consentFromHeaders(c.req.header('cookie'), c.req.header('sec-gpc')) });
    return link(user);
  }

  // App Android: troca o código de uso único (vindo do navegador do sistema) pela sessão na WebView
  app.post('/app/api/oauth/handoff', async c => {
    if (!sameOrigin(c)) return err(c, 403, 'Origem não permitida.');
    const ip = ipOf(c);
    const wait = loginByIp.blocked(ip);
    if (wait) return err(c, 429, 'Muitas tentativas. Aguarde e tente de novo.', { 'Retry-After': String(wait) });
    const b = await readBody(c, z.object({ code: z.string().min(20).max(200), verifier: z.string().min(43).max(128) }));
    if (!b.ok) return err(c, 400, 'Código inválido.');
    loginByIp.hit(ip);
    const h = await store.consumeHandoff(s256(b.data.code));
    if (!h || !sameToken(s256(b.data.verifier), h.challenge)) return err(c, 401, OAUTH_ERRORS.expirado);
    const s = await startSession(c, h.userId, h.merchantId);
    const m = await store.getMerchant(h.merchantId);
    return okj(c, { merchant: { id: h.merchantId, name: m?.name ?? '' }, csrf: s.csrf });
  });

  // ---------- Sessão obrigatória daqui em diante ----------
  app.use('/app/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/app/api/login' || p === '/app/api/signup' || p === '/app/api/oauth/providers' || p === '/app/api/oauth/handoff') return next();
    const token = getCookie(c, SESSION_COOKIE);
    const s = token ? await store.getSession(sessionId(token)) : null;
    if (!s) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (!sameOrigin(c)) return err(c, 403, 'Origem não permitida.');
      if (!sameToken(c.req.header('X-CSRF-Token') ?? '', s.csrf)) return err(c, 403, 'Sessão inválida para esta ação. Recarregue a página.');
    }
    // Teste/Produção: o painel escolhe por requisição (cabeçalho X-MP-Mode). Produção só para loja aprovada pelo admin.
    let mode: Mode = 'test';
    if ((c.req.header(MODE_HEADER) ?? '').toLowerCase() === 'live') {
      const m = await store.getMerchant(s.merchantId);
      if (!m?.liveApprovedAt) return err(c, 403, 'Produção ainda não liberada para esta loja.');
      mode = 'live';
    }
    (c as Context<{ Variables: S }>).set('session', { ...s, mode });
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
    const ids = await store.listIdentities(u.id);
    return okj(c, {
      csrf: s.csrf, mode: s.mode,
      merchant: {
        id: m.id, name: m.name, taxId: u.taxId, liveEnabled: !!m.liveApprovedAt, feeTier: tierOrDefault(m.feeTier), pixFee: feeFor('pix', tierOrDefault(m.feeTier)),
        // faixa que vale agora ('pro' com o Plano R$ 50 em vigor) e a situação do plano
        effectiveTier: effectiveTier(m), plan: planStatus(m, plan),
      },
      user: {
        id: u.id, email: u.email, createdAt: u.createdAt.toISOString(), hasPassword: !!u.passwordHash,
        logins: ids.map(i => ({ provider: i.provider, email: i.email, createdAt: i.createdAt.toISOString() })),
      },
      oauth: Object.keys(providers),
      // Pixel da Vertal ligado: id do lojista só em sha256 (nunca o id puro)
      ...(pixel?.on ? { vertal: { external_id: pixel.externalId(m.id) } } : {}),
    });
  });

  app.post('/app/api/account', async c => {
    const b = await readBody(c, z.object({
      name: z.string().trim().min(2, 'O nome da loja precisa de pelo menos 2 letras.').max(120, 'Nome da loja muito longo.').optional(),
      taxId: z.string().refine(isTaxId, 'CPF ou CNPJ inválido.').optional(),
    }).refine(v => v.name !== undefined || v.taxId !== undefined, 'Nada para salvar.'));
    if (!b.ok) return err(c, 400, b.error);
    const s = sess(c);
    if (b.data.taxId !== undefined) {
      // o documento é informado uma vez (contas criadas pelo Google/GitMoon); trocar depois passa pelo suporte
      const u = await store.getUser(s.userId);
      if (u?.taxId) return err(c, 409, 'O CPF ou CNPJ já foi informado. Para trocar, fale com o suporte.');
      await store.updateUserTaxId(s.userId, digits(b.data.taxId));
    }
    if (b.data.name !== undefined) await store.updateMerchantName(s.merchantId, b.data.name);
    const [u, m] = await Promise.all([store.getUser(s.userId), store.getMerchant(s.merchantId)]);
    return okj(c, { name: m?.name ?? '', taxId: u?.taxId ?? null });
  });

  // ---------- Plano R$ 50 (src/plan.ts) ----------
  // A mensalidade é um Pix criado na conta que recebe os planos (PLAN_BILLING_MERCHANT_ID), sempre real, mesmo com
  // o painel em modo de teste. O plano liga quando esse Pix é confirmado (markPaid → onPlanChargePaid).
  const billing = () => ({ merchantId: plan.billingMerchantId, mode: plan.chargeMode });
  const planChargeView = (ch: any) => ch && ({
    id: ch.id, amount: ch.amount, status: ch.status, paymentUrl: ch.paymentUrl, brCode: ch.brCode ?? null, expiresAt: ch.expiresAt, paidAt: ch.paidAt ?? null,
  });
  /** última cobrança do plano da loja, consultada no provedor (a consulta já dá baixa e liga o plano se foi paga) */
  const lastPlanCharge = async (merchantId: string) => {
    const m = await store.getMerchant(merchantId);
    if (!m?.planChargeId || !plan.billingMerchantId) return null;
    const r = await callAs(billing(), 'GET', `/v1/pix/charges/${encodeURIComponent(m.planChargeId)}`);
    return r.error ? null : r.data;
  };
  const planView = async (merchantId: string) => {
    const charge = await lastPlanCharge(merchantId).catch(() => null);
    const [m, payments] = await Promise.all([store.getMerchant(merchantId), store.listPlanPayments(merchantId, 12)]);
    return {
      ...planStatus(m, plan),
      pendingCharge: charge && charge.status === 'PENDING' ? planChargeView(charge) : null,
      lastCharge: planChargeView(charge),
      payments: payments.map(p => ({ chargeId: p.chargeId, amount: p.amount, startsAt: p.startsAt.toISOString(), expiresAt: p.expiresAt.toISOString(), paidAt: p.createdAt.toISOString() })),
    };
  };
  app.get('/app/api/plan', async c => okj(c, await planView(sess(c).merchantId)));
  // Assinar ou renovar: gera (ou devolve, se ainda está aberta) a cobrança Pix da mensalidade
  app.post('/app/api/plan/subscribe', async c => {
    const s = sess(c);
    if (!plan.billingMerchantId) return err(c, 503, `O ${PLAN_NAME} ainda não está liberado. Fale com o suporte.`);
    if (s.merchantId === plan.billingMerchantId) return err(c, 400, 'Esta é a conta que recebe as mensalidades do plano.');
    const [m, u] = await Promise.all([store.getMerchant(s.merchantId), store.getUser(s.userId)]);
    if (!m) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    if (tierOrDefault(m.feeTier) === 'owner') return err(c, 400, 'Sua loja já tem Pix sem taxa. O plano não muda nada para ela.');
    const open = await lastPlanCharge(s.merchantId).catch(() => null);
    if (open && open.status === 'PENDING') return okj(c, { charge: planChargeView(open), plan: await planView(s.merchantId) });
    const r = await callAs(billing(), 'POST', '/v1/pix/charges', {
      amount: plan.priceCents, expiresIn: plan.chargeExpiresIn,
      description: `${PLAN_NAME} · Dona Maria Pay · ${plan.periodDays} dias`.slice(0, 140),
      metadata: planChargeMeta(s.merchantId, plan),
      customer: { ...(m.name.length >= 2 ? { name: m.name.slice(0, 200) } : {}), ...(u?.taxId ? { taxId: u.taxId } : {}), ...(u?.email ? { email: u.email } : {}) },
    });
    if (r.error) return err(c, 502, 'Não foi possível gerar o Pix do plano agora. Tente de novo em instantes.');
    const ch = r.data as any;
    await store.setMerchantPlanCharge(s.merchantId, ch.id);
    return okj(c, { charge: planChargeView(ch), plan: await planView(s.merchantId) }, 201);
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
  // (só do modo atual: uma cobrança real não abre no modo de teste e vice-versa)
  const chargePath = async (s: AppSession, id: string) => {
    const ch = await store.getCharge(id, s.merchantId);
    return !ch || ch.mode !== s.mode ? null : ch.kind === 'boleto' ? '/v1/boletos/' : '/v1/pix/charges/';
  };
  const notHere = (c: Context) => err(c, 404, sess(c).mode === 'live' ? 'Cobrança não encontrada em Produção.' : 'Cobrança não encontrada.');
  /** cobrança real paga/gerada na InfinitePay: o link não cancela nem estorna pela API (só pelo app da InfinitePay) */
  const liveInfinitePay = async (s: AppSession, id: string) => {
    if (s.mode !== 'live') return false;
    const ch = await store.getCharge(id, s.merchantId);
    return ch?.provider === 'infinitepay';
  };
  app.get('/app/api/charges/:id', async c => {
    const id = c.req.param('id'), base = await chargePath(sess(c), id);
    if (!base) return notHere(c);
    return relay(c, await call(sess(c), 'GET', base + encodeURIComponent(id)));
  });
  for (const action of ['cancel', 'simulate-payment'] as const) {
    app.post(`/app/api/charges/:id/${action}`, async c => {
      const s = sess(c), id = c.req.param('id'), base = await chargePath(s, id);
      if (!base) return notHere(c);
      if (s.mode === 'live' && action === 'simulate-payment') return err(c, 403, 'Em Produção o pagamento é real: não dá para simular.');
      if (action === 'cancel' && await liveInfinitePay(s, id)) return err(c, 400, 'Pix real da InfinitePay não cancela pelo painel: o link continua valendo. Se precisar, desative pelo app da InfinitePay.');
      return relay(c, await call(s, 'POST', `${base}${encodeURIComponent(id)}/${action}`));
    });
  }
  app.post('/app/api/charges/:id/refund', async c => {
    const s = sess(c);
    if (!(await chargePath(s, c.req.param('id')))) return notHere(c);
    if (await liveInfinitePay(s, c.req.param('id'))) return err(c, 400, 'Reembolso de venda real é feito no app da InfinitePay.');
    return relay(c, await call(s, 'POST', '/v2/transparents/refund', { id: c.req.param('id'), reason: 'Reembolso pelo app' }));
  });

  // Verificar pagamento (Produção, InfinitePay): consulta a cobrança, o que chama o payment_check da InfinitePay
  // quando já temos slug + transaction_nsu (vêm no webhook ou na volta do comprador). Sem eles não há o que conferir.
  app.post('/app/api/charges/:id/check', async c => {
    const s = sess(c), id = c.req.param('id');
    if (s.mode !== 'live') return err(c, 400, 'Verificar pagamento é só para cobranças de Produção.');
    const base = await chargePath(s, id);
    if (!base) return notHere(c);
    const r = await call(s, 'GET', base + encodeURIComponent(id));
    if (r.error) return relay(c, r);
    const route = d.pixRouter ? await d.pixRouter.getRoute(id).catch(() => null) : null;
    const pd = (route?.providerData ?? {}) as Record<string, unknown>;
    const confirmable = !!(pd.transaction_nsu && (pd.invoice_slug || pd.slug));
    return okj(c, { ...(r.data as any), check: { provider: route?.provider ?? null, confirmable } });
  });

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
    if (method === 'BOLETO' && amount < BOLETO_MIN_CENTS) return err(c, 400, `${BOLETO_MIN_MESSAGE}.`);
    if (method === 'BOLETO' && (!cu?.name || !cu?.taxId)) return err(c, 400, 'Boleto precisa do nome e do CPF ou CNPJ de quem vai pagar.');
    if (hasCustomer && (!cu?.name || !cu?.taxId)) return err(c, 400, 'Para identificar o pagador, informe nome e CPF ou CNPJ. Ou deixe os dois em branco.');
    if (cu?.taxId && !isTaxId(cu.taxId)) return err(c, 400, 'CPF ou CNPJ do pagador inválido.');
    const customer = hasCustomer ? { name: cu!.name!, taxId: digits(cu!.taxId!), ...(cu!.email ? { email: cu!.email } : {}) } : undefined;
    const s = sess(c);
    if (s.mode === 'live') {
      // Produção: só Pix, pelo roteador (InfinitePay). O link de pagamento da InfinitePay é o que o cliente abre.
      if (method !== 'PIX') return err(c, 400, 'Boleto real pelo painel ainda não está disponível. Use Pix.');
      if (amount < LIVE_PIX_MIN_CENTS) return err(c, 400, `${LIVE_PIX_MIN_MESSAGE}.`);
      const plan = d.pixRouter?.allowed(s.merchantId) ? await d.pixRouter.plan(s.merchantId, 'live', {}).catch(() => null) : null;
      if (!plan || !plan.ok || !plan.order.length) return err(c, 400, 'Pix real pelo painel ainda não está liberado para esta loja.');
      const r = await call(s, 'POST', '/v1/pix/charges', {
        amount, expiresIn: LIVE_PIX_EXPIRES_S, ...(description ? { description } : {}),
        ...(customer ? { customer: { name: customer.name, taxId: customer.taxId, ...(customer.email ? { email: customer.email } : {}) } } : {}),
      });
      if (r.error) return relay(c, r);
      if (!(r.data as any)?.routing) return err(c, 502, 'Não foi possível gerar o Pix real agora. Tente de novo em instantes.');
      const { brCodeBase64: _q, ...v } = r.data as any;
      return okj(c, v, 201);
    }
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
    if (b.data.boleto && b.data.amount < BOLETO_MIN_CENTS) return err(c, 400, `${BOLETO_MIN_MESSAGE}. Para valores menores, crie o link só com Pix.`);
    const s = sess(c);
    if (s.mode === 'live') {
      if (b.data.boleto) return err(c, 400, 'Boleto real pelo painel ainda não está disponível. Crie o link só com Pix.');
      if (b.data.amount < LIVE_PIX_MIN_CENTS) return err(c, 400, `${LIVE_PIX_MIN_MESSAGE}.`);
      if (!d.pixRouter?.allowed(s.merchantId)) return err(c, 400, 'Pix real pelo painel ainda não está liberado para esta loja.');
    }
    const p = await call(s, 'POST', '/v2/products/create', { externalId: `app_${rand(16)}`, name: b.data.name, price: b.data.amount });
    if (p.error) return relay(c, p);
    const l = await call(s, 'POST', '/v2/payment-links/create', { items: [{ id: (p.data as any).id, quantity: 1 }], methods: b.data.boleto ? ['PIX', 'BOLETO'] : ['PIX'] });
    if (l.error) return relay(c, l);
    const v = l.data as any;
    return okj(c, { id: v.id, url: v.url, amount: v.amount, status: v.status, methods: v.methods, createdAt: v.createdAt, name: b.data.name }, 201);
  });

  // ---------- Chaves de API (teste: self-service; produção: self-service só depois da aprovação do admin) ----------
  const keyView = (k: Awaited<ReturnType<Store['listApiKeys']>>[number]) => ({
    id: k.id, mode: k.mode, prefix: k.prefix, label: k.label, fullAccess: k.permissions == null,
    createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null, revokedAt: k.revokedAt?.toISOString() ?? null,
  });
  app.get('/app/api/keys', async c => okj(c, (await store.listApiKeys(sess(c).merchantId)).map(keyView)));
  app.post('/app/api/keys', async c => {
    const b = await readBody(c, z.object({ label: z.string().trim().max(60, 'Nome muito longo.').optional(), mode: z.enum(['test', 'live']).default('test') }));
    if (!b.ok) return err(c, 400, b.error);
    const s = sess(c);
    if (b.data.mode === 'live') {
      const u = await store.getUser(s.userId);
      if (!u?.taxId) return err(c, 403, 'Informe o CPF ou CNPJ em Conta antes de pedir chaves de produção.');
      const m = await store.getMerchant(s.merchantId);
      if (!m?.liveApprovedAt) return err(c, 403, 'Chaves de produção são liberadas após a aprovação da conta.');
    }
    const active = (await store.listApiKeys(s.merchantId)).filter(k => !k.revokedAt).length;
    if (active >= MAX_ACTIVE_KEYS) return err(c, 400, `Limite de ${MAX_ACTIVE_KEYS} chaves ativas. Revogue uma antes de criar outra.`);
    const mode: Mode = b.data.mode;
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
    [/Boleto a partir de R\$ 10,00/i, 'Boleto a partir de R$ 10,00.'],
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

const PRIVACY_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacidade · Dona Maria Pay</title><style>body{margin:0;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;color:#1d1d1f;background:#fbfbfd}
main{max-width:640px;margin:0 auto;padding:48px 24px}h1{font-size:28px;margin:0 0 24px}h2{font-size:17px;margin:32px 0 8px}a,button{color:inherit}
button{background:none;border:0;padding:0;font:inherit;text-decoration:underline;cursor:pointer}
.back{display:inline-grid;place-items:center;width:40px;height:40px;margin:0 0 16px -8px;border-radius:12px;color:inherit;text-decoration:none}.back:hover,.back:focus-visible{background:rgba(127,127,127,.14)}
.back svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}@media (prefers-color-scheme:dark){body{background:#000;color:#f5f5f7}}</style></head>
<body><main><a class="back" id="back" href="/app" aria-label="Voltar" title="Voltar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>
<h1>Privacidade</h1>
<p>A Dona Maria Pay é o sistema de pagamentos da Vertal Company (Laercio Borges, MEI, CNPJ 65.822.139/0001-66), São Paulo, Brasil. Usamos os dados da sua conta (e-mail, nome da loja) e das cobranças para operar o serviço. Não vendemos seus dados.</p>
<h2>Medição de uso e cookie</h2>
<p>Se você tocar em “Aceitar” no aviso de cookies, carregamos o pixel de medição da Vertal (vertal.js) para contar visitas e etapas como cadastro e entrada. Ele recebe o nome do evento, um identificador da loja em hash (sha256) e o IP truncado; nunca CPF/CNPJ, dados de pagadores, cartão ou chaves de API. O “Aceitar” fica no cookie <code>vertal_consent</code> por 12 meses, renovado a cada visita. Se você recusar, nada é carregado e perguntamos de novo na próxima visita; com o sinal Global Privacy Control do navegador, também nada é carregado.
<button type="button" onclick="window.VertalConsent&&window.VertalConsent.open()">Alterar preferências de cookies</button></p>
<p>Dúvidas ou pedidos sobre seus dados: contato@vertal.dev.</p>
<p><a href="/app">Voltar</a></p></main>
<script>(function(){var b=document.getElementById('back');var r='';try{r=document.referrer?new URL(document.referrer).origin:''}catch(e){}if(r===location.origin&&history.length>1)b.onclick=function(e){e.preventDefault();history.back()}})()</script></body></html>`;
