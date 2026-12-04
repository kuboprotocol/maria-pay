// App do lojista (/app): cadastro, entrada, sessão, CSRF, limite de tentativas, cobranças, links, chaves e webhooks.
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { MemoryStore } from '../src/store.js';
import { createHash, generateKeyPairSync, sign as signData } from 'node:crypto';
import type { OAuthProvider, ProviderId } from '../src/oauth.js';

const store = new MemoryStore();
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });

type Res = { status: number; body: any; headers: Headers };
class Client {
  cookie = '';
  csrf = '';
  constructor(public ip = '203.0.113.10') {}
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': this.ip, ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET' && !('X-CSRF-Token' in extra)) headers['X-CSRF-Token'] = this.csrf;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /__Host-mp_session=([^;]*)/.exec(set);
      if (m) this.cookie = m[1] ? `__Host-mp_session=${m[1]}` : '';
    }
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* html, js */ }
    if (parsed?.data?.csrf) this.csrf = parsed.data.csrf;
    return { status: res.status, body: parsed, headers: res.headers };
  }
  get = (p: string, extra?: Record<string, string>) => this.req('GET', p, undefined, extra);
  post = (p: string, b?: unknown, extra?: Record<string, string>) => this.req('POST', p, b ?? {}, extra);
}

// ---------- senhas ----------
const h = await hashPassword('segredo-forte-1');
assert.match(h, /^scrypt\$16384\$8\$1\$[\w-]+\$[\w-]+$/);
assert.ok(await verifyPassword('segredo-forte-1', h));
assert.ok(!(await verifyPassword('segredo-forte-2', h)));
assert.notEqual(await hashPassword('segredo-forte-1'), h); // sal diferente
console.log('✔ Senha com scrypt e sal');

// ---------- página, manifest e service worker ----------
{
  const c = new Client();
  const page = await c.get('/app');
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="pt-BR">/);
  assert.match(page.body, /\/app\/manifest\.webmanifest/);
  assert.match(page.body, /\/app\/app\.js\?v=[0-9a-f]{10}/);
  assert.ok(!/\{\{V\}\}/.test(page.body));
  const man = await c.get('/app/manifest.webmanifest');
  assert.equal(man.body.start_url, '/app');
  assert.equal(man.body.name, 'Dona Maria Pay');
  assert.ok(man.body.icons.some((i: any) => i.sizes === '512x512'));
  const sw = await c.get('/app/sw.js');
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('service-worker-allowed'), '/app');
  assert.match(sw.body, /\/app\/api/);
  assert.equal((await c.get('/app/app.js?v=1')).status, 200);
  assert.equal((await c.get('/app/app.css?v=1')).status, 200);
  // a página do app não recebe o CORS aberto da API
  assert.equal(page.headers.get('access-control-allow-origin'), null);
  assert.equal((await c.get('/')).body.name, 'Dona Maria Pay'); // rota antiga intacta
  assert.equal((await c.get('/v1/fees')).status, 401);     // continua exigindo chave
  console.log('✔ /app, manifest, service worker e rotas antigas');
}

// ---------- cadastro ----------
const ana = new Client('203.0.113.20');
{
  assert.equal((await ana.get('/app/api/me')).status, 401);
  let r = await ana.post('/app/api/signup', { name: 'Doces da Ana', email: 'ana@exemplo.com', password: 'curta', taxId: '529.982.247-25' });
  assert.equal(r.status, 400); assert.match(r.body.error, /8 caracteres/);
  r = await ana.post('/app/api/signup', { name: 'Doces da Ana', email: 'ana@exemplo.com', password: 'senha-da-ana-1', taxId: '111.111.111-11' });
  assert.equal(r.status, 400); assert.match(r.body.error, /CPF ou CNPJ inválido/);
  r = await ana.post('/app/api/signup', { name: 'Doces da Ana', email: 'Ana@Exemplo.com', password: 'senha-da-ana-1', taxId: '529.982.247-25' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const set = r.headers.get('set-cookie')!;
  assert.match(set, /^__Host-mp_session=/);
  assert.match(set, /HttpOnly/i); assert.match(set, /Secure/i); assert.match(set, /SameSite=Strict/i); assert.match(set, /Path=\//);
  assert.ok(ana.cookie && ana.csrf);
  const dup = await new Client('203.0.113.21').post('/app/api/signup', { name: 'Outra', email: 'ana@exemplo.com', password: 'outra-senha-1', taxId: '65.822.139/0001-66' });
  assert.equal(dup.status, 409);
  // senha nunca em texto
  const u = [...store.users.values()].find(x => x.email === 'ana@exemplo.com')!;
  assert.ok(u.passwordHash!.startsWith('scrypt$') && !u.passwordHash!.includes('senha-da-ana-1'));
  assert.equal(u.taxId, '52998224725');
  // sessão guarda só o hash do token
  const token = ana.cookie.split('=')[1];
  assert.ok(![...store.sessions.keys()].includes(token));
  const me = await ana.get('/app/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.data.merchant.name, 'Doces da Ana');
  assert.equal(me.body.data.mode, 'test');
  assert.equal(me.body.data.user.email, 'ana@exemplo.com');
  assert.equal(me.headers.get('cache-control'), 'no-store');
  // o cadastro não cria chave de produção nenhuma
  assert.equal((await store.listApiKeys(me.body.data.merchant.id)).length, 0);
  console.log('✔ Cadastro: validação, e-mail único, cookie httpOnly/Secure/SameSite, hash da senha e da sessão');
}

// ---------- CSRF e origem ----------
{
  let r = await ana.post('/app/api/account', { name: 'Doces da Ana Ltda' }, { 'X-CSRF-Token': '' });
  assert.equal(r.status, 403);
  r = await ana.post('/app/api/account', { name: 'Doces da Ana Ltda' }, { 'X-CSRF-Token': 'x'.repeat(32) });
  assert.equal(r.status, 403);
  r = await ana.post('/app/api/account', { name: 'Doces da Ana Ltda' }, { Origin: 'https://site-malicioso.example' });
  assert.equal(r.status, 403);
  r = await ana.post('/app/api/account', { name: 'Doces da Ana Ltda' }, { Origin: 'http://localhost' });
  assert.equal(r.status, 200);
  assert.equal((await store.getMerchant((await ana.get('/app/api/me')).body.data.merchant.id))!.name, 'Doces da Ana Ltda');
  const login = await new Client('203.0.113.22').post('/app/api/login', { email: 'ana@exemplo.com', password: 'senha-da-ana-1' }, { Origin: 'https://site-malicioso.example' });
  assert.equal(login.status, 403);
  console.log('✔ CSRF: token obrigatório nas escritas e origem conferida');
}

// ---------- entrada e limite de tentativas ----------
{
  const c = new Client('203.0.113.30');
  let r = await c.post('/app/api/login', { email: 'ana@exemplo.com', password: 'errada' });
  assert.equal(r.status, 401); assert.equal(r.body.error, 'E-mail ou senha incorretos.');
  r = await c.post('/app/api/login', { email: 'ninguem@exemplo.com', password: 'qualquer' });
  assert.equal(r.status, 401); assert.equal(r.body.error, 'E-mail ou senha incorretos.'); // mesma mensagem
  r = await c.post('/app/api/login', { email: 'ANA@exemplo.com', password: 'senha-da-ana-1' });
  assert.equal(r.status, 200); assert.ok(c.cookie);
  assert.equal((await c.get('/app/api/me')).body.data.user.email, 'ana@exemplo.com');
  // 5 erros seguidos no mesmo e-mail bloqueiam por 15 minutos, mesmo com a senha certa
  const atk = new Client('198.51.100.7');
  for (let i = 0; i < 5; i++) assert.equal((await atk.post('/app/api/login', { email: 'ana@exemplo.com', password: `chute-${i}` })).status, 401);
  r = await atk.post('/app/api/login', { email: 'ana@exemplo.com', password: 'senha-da-ana-1' });
  assert.equal(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) > 0);
  // limite por IP: 30 tentativas
  const ipc = new Client('198.51.100.8');
  for (let i = 0; i < 30; i++) await ipc.post('/app/api/login', { email: `x${i}@exemplo.com`, password: 'x' });
  assert.equal((await ipc.post('/app/api/login', { email: 'outro@exemplo.com', password: 'x' })).status, 429);
  console.log('✔ Entrada: e-mail sem diferença de maiúsculas, mensagem única, limite por e-mail e por IP');
}

// ---------- saldo e cobranças ----------
const merchantId = (await ana.get('/app/api/me')).body.data.merchant.id as string;
let pixId = '';
{
  let b = await ana.get('/app/api/balance');
  assert.equal(b.status, 200);
  assert.deepEqual([b.body.data.gross, b.body.data.net, b.body.data.pendingCount], [0, 0, 0]);
  let r = await ana.post('/app/api/charges', { method: 'PIX', amount: 2500, description: 'Bolo de cenoura' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  pixId = r.body.data.id;
  assert.match(pixId, /^pix_char_/);
  assert.ok(r.body.data.brCode && r.body.data.brCodeBase64 && r.body.data.paymentUrl.endsWith(`/pay/${pixId}`));
  assert.equal(r.body.data.status, 'PENDING');
  assert.equal((await store.getChargePublic(pixId))!.merchantId, merchantId);
  assert.equal((await store.getChargePublic(pixId))!.origin, 'transparent');
  r = await ana.post('/app/api/charges', { method: 'PIX', amount: 50 });
  assert.equal(r.status, 400); assert.match(r.body.error, /mínimo/);
  r = await ana.post('/app/api/charges', { method: 'BOLETO', amount: 999, description: 'Pouco', customer: { name: 'Maria Silva', taxId: '529.982.247-25' } });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'Boleto a partir de R$ 10,00.');
  r = await ana.post('/app/api/charges', { method: 'BOLETO', amount: 15000, description: 'Encomenda' });
  assert.equal(r.status, 400); assert.match(r.body.error, /nome e do CPF/);
  r = await ana.post('/app/api/charges', { method: 'BOLETO', amount: 15000, description: 'Encomenda', customer: { name: 'Maria Silva', taxId: '529.982.247-25' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.kind, 'boleto'); assert.ok(r.body.data.boleto.digitableLine);
  const list = await ana.get('/app/api/charges');
  assert.equal(list.body.data.length, 2);
  assert.ok(list.body.data.every((x: any) => !('brCodeBase64' in x)));
  b = await ana.get('/app/api/balance');
  assert.equal(b.body.data.pendingCount, 2); assert.equal(b.body.data.pendingAmount, 17500);
  r = await ana.post(`/app/api/charges/${pixId}/simulate-payment`);
  assert.equal(r.status, 200); assert.equal(r.body.data.status, 'PAID');
  b = await ana.get('/app/api/balance');
  assert.equal(b.body.data.gross, 2500); assert.equal(b.body.data.fees, 25); assert.equal(b.body.data.net, 2475); // cadastro pelo app = faixa developer (Pix R$ 0,25)
  r = await ana.post(`/app/api/charges/${pixId}/refund`); // mesma regra da API: o reembolso sai do saldo líquido
  assert.equal(r.status, 400); assert.match(r.body.error, /Saldo insuficiente/);
  const p2 = await ana.post('/app/api/charges', { method: 'PIX', amount: 5000, description: 'Torta' });
  assert.equal((await ana.post(`/app/api/charges/${p2.body.data.id}/simulate-payment`)).body.data.status, 'PAID');
  r = await ana.post(`/app/api/charges/${pixId}/refund`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await ana.get(`/app/api/charges/${pixId}`)).body.data.status, 'REFUNDED');
  const bolId = list.body.data.find((x: any) => x.kind === 'boleto').id;
  r = await ana.post(`/app/api/charges/${bolId}/cancel`);
  assert.equal(r.body.data.status, 'CANCELLED');
  assert.equal((await ana.get('/app/api/charges/nada_123')).status, 404);
  console.log('✔ Saldo e cobranças: Pix, boleto, lista, detalhe, simular, reembolsar, cancelar');
}

// ---------- links de pagamento ----------
{
  let r = await ana.post('/app/api/links', { name: 'Bolo inteiro', amount: 8000, boleto: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.data.id, /^bill_/); assert.deepEqual(r.body.data.methods, ['PIX', 'BOLETO']);
  r = await ana.get('/app/api/links');
  assert.equal(r.body.data.length, 1); assert.equal(r.body.data[0].name, 'Bolo inteiro'); assert.equal(r.body.data[0].amount, 8000);
  assert.equal((await ana.post('/app/api/links', { name: 'X', amount: 50 })).status, 400);
  r = await ana.post('/app/api/links', { name: 'Brigadeiro', amount: 999, boleto: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /^Boleto a partir de R\$ 10,00/);
  // formulário do app: mínimo do boleto e taxa lida de /fees, sem valor fixo errado
  const js = (await ana.get('/app/app.js?v=1')).body as string;
  assert.ok(js.includes('BOLETO_MIN = 1000') && js.includes("fetch('/fees'") && !js.includes('brl(50)') && !js.includes('R$ 3,00'));
  console.log('✔ Links de pagamento');
}

// ---------- chaves de API ----------
let keyId = '', key = '';
{
  let r = await ana.post('/app/api/keys', { label: 'Site da loja' });
  assert.equal(r.status, 201);
  key = r.body.data.key; keyId = r.body.data.id;
  assert.match(key, /^sp_test_[A-Za-z0-9]{40}$/);
  assert.equal(r.body.data.prefix, key.slice(0, 12));
  r = await ana.get('/app/api/keys');
  assert.equal(r.body.data.length, 1);
  assert.ok(!JSON.stringify(r.body).includes(key)); // a chave só aparece na criação
  assert.equal(r.body.data[0].label, 'Site da loja');
  // a chave funciona na API e enxerga a mesma loja
  const bal = await app.request('/v1/merchant/balance', { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(bal.status, 200);
  assert.equal(((await bal.json()) as any).data.gross, 7500);
  r = await ana.post('/app/api/keys', { mode: 'live' });
  assert.equal(r.status, 403); assert.match(r.body.error, /aprovação da conta/);
  assert.ok(!(await store.listApiKeys(merchantId)).some(k => k.mode === 'live'));
  console.log('✔ Chaves: sp_test_ self-service mostrada uma vez, funciona na API; sp_live_ bloqueada');
  // aprovada pelo admin: a própria loja cria a chave sp_live_ no app (mostrada uma vez); outras lojas continuam bloqueadas
  assert.equal((await ana.get('/app/api/me')).body.data.merchant.liveEnabled, false);
  await store.setMerchantLiveApproved(merchantId, true);
  assert.equal((await ana.get('/app/api/me')).body.data.merchant.liveEnabled, true);
  r = await ana.post('/app/api/keys', { mode: 'live', label: 'Produção' });
  assert.equal(r.status, 201); assert.match(r.body.data.key, /^sp_live_[A-Za-z0-9]{40}$/); assert.equal(r.body.data.mode, 'live');
  const liveKey = r.body.data.key as string, liveId = r.body.data.id as string;
  const lst = await ana.get('/app/api/keys');
  assert.ok(!JSON.stringify(lst.body).includes(liveKey));
  assert.ok(lst.body.data.some((k: any) => k.id === liveId && k.mode === 'live'));
  const lbal = await app.request('/v1/merchant/balance', { headers: { Authorization: `Bearer ${liveKey}` } });
  assert.equal(lbal.status, 200); assert.equal(((await lbal.json()) as any).data.gross, 0, 'produção não vê dados de teste');
  assert.equal((await ana.post(`/app/api/keys/${liveId}/revoke`)).status, 200);
  assert.equal((await app.request('/v1/merchant/balance', { headers: { Authorization: `Bearer ${liveKey}` } })).status, 401);
  await store.setMerchantLiveApproved(merchantId, false);
  r = await ana.post('/app/api/keys', { mode: 'live' });
  assert.equal(r.status, 403); assert.match(r.body.error, /aprovação da conta/);
  assert.ok(((await ana.get('/app/app.js?v=1')).body as string).includes('data-new-live-key'));
  console.log('✔ Chaves: loja aprovada cria sp_live_ no app; sem aprovação continua bloqueada');

}

// ---------- webhooks ----------
{
  let r = await ana.post('/app/api/webhooks', { name: 'Servidor', endpoint: 'https://example.com/hook', events: ['transparent.completed'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.data.secret?.length >= 32);
  const id = r.body.data.id;
  r = await ana.get('/app/api/webhooks');
  assert.equal(r.body.data.length, 1); assert.ok(!('secret' in r.body.data[0]));
  r = await ana.post('/app/api/webhooks', { name: 'Servidor', endpoint: 'https://example.com/hook', events: ['transparent.completed'] });
  assert.equal(r.status, 400); assert.match(r.body.error, /Já existe/);
  r = await ana.post(`/app/api/webhooks/${id}/delete`);
  assert.equal(r.status, 200);
  assert.equal((await ana.get('/app/api/webhooks')).body.data.length, 0);
  console.log('✔ Webhooks: criar, listar, duplicado, remover');
}

// ---------- isolamento entre lojas ----------
{
  const bia = new Client('203.0.113.40');
  assert.equal((await bia.post('/app/api/signup', { name: 'Loja da Bia', email: 'bia@exemplo.com', password: 'senha-da-bia-1', taxId: '65.822.139/0001-66' })).status, 201);
  assert.equal((await bia.get(`/app/api/charges/${pixId}`)).status, 404);
  assert.equal((await bia.post(`/app/api/charges/${pixId}/cancel`)).status, 404);
  assert.equal((await bia.get('/app/api/charges')).body.data.length, 0);
  assert.equal((await bia.post(`/app/api/keys/${keyId}/revoke`)).status, 404);
  assert.equal((await bia.get('/app/api/links')).body.data.length, 0);
  console.log('✔ Isolamento: uma loja não vê nem mexe nos dados de outra');
}

// ---------- revogar chave, expirar e encerrar sessão ----------
{
  assert.equal((await ana.post(`/app/api/keys/${keyId}/revoke`)).status, 200);
  assert.equal((await ana.post(`/app/api/keys/${keyId}/revoke`)).status, 404);
  assert.equal((await app.request('/v1/merchant/balance', { headers: { Authorization: `Bearer ${key}` } })).status, 401);
  assert.ok((await ana.get('/app/api/keys')).body.data[0].revokedAt);

  const other = new Client('203.0.113.50');
  await other.post('/app/api/login', { email: 'bia@exemplo.com', password: 'senha-da-bia-1' });
  for (const s of store.sessions.values()) if (s.merchantId !== merchantId) s.expiresAt = new Date(Date.now() - 1000);
  assert.equal((await other.get('/app/api/me')).status, 401);

  const r = await ana.post('/app/api/logout');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie') ?? '', /__Host-mp_session=;/);
  ana.cookie = '';
  assert.equal((await ana.get('/app/api/me')).status, 401);
  console.log('✔ Revogação de chave, sessão expirada e saída');
}

// ---------- Entrar com Google / GitMoon (provedores falsos: OIDC + PKCE) ----------
{
  // sem client id/secret no ambiente, nenhum botão aparece
  assert.deepEqual((await new Client().get('/app/api/oauth/providers')).body.data, []);

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as any), kid: 'k1', use: 'sig', alg: 'ES256' };
  const { privateKey: wrongKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (claims: Record<string, unknown>, key = privateKey) => {
    const head = b64({ alg: 'ES256', kid: 'k1', typ: 'JWT' }) + '.' + b64(claims);
    return head + '.' + signData('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  };
  const mk = (id: ProviderId, trustEmail: boolean, tokenAuth: OAuthProvider['tokenAuth']): OAuthProvider => ({
    id, label: id === 'google' ? 'Google' : 'GitMoon', clientId: `${id}-client`, clientSecret: `${id}-secret`,
    issuer: [`https://${id}.test`], authorizationEndpoint: `https://${id}.test/authorize`, tokenEndpoint: `https://${id}.test/token`,
    jwksUri: `https://${id}.test/jwks`, scope: 'openid email profile', tokenAuth, trustEmail,
  });
  const providers = { google: mk('google', true, 'client_secret_post'), gitmoon: mk('gitmoon', false, 'client_secret_basic') };
  // "servidor de autorização" falso: guarda o pedido de cada code e confere PKCE, redirect_uri e cliente na troca
  const issued = new Map<string, { p: ProviderId; challenge: string; redirect: string; claims: Record<string, unknown>; key?: any }>();
  let tokenCalls = 0;
  const fakeFetch = (async (url: any, init: any = {}) => {
    const u = String(url);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.endsWith('/jwks')) return json({ keys: [jwk] });
    if (u.endsWith('/token')) {
      tokenCalls++;
      const f = new URLSearchParams(String(init.body));
      const it = issued.get(f.get('code') ?? '');
      if (!it) return json({ error: 'invalid_grant' }, 400);
      issued.delete(f.get('code')!);
      const p = providers[it.p];
      const auth = p.tokenAuth === 'client_secret_basic'
        ? init.headers.Authorization === 'Basic ' + Buffer.from(`${p.clientId}:${p.clientSecret}`).toString('base64')
        : f.get('client_id') === p.clientId && f.get('client_secret') === p.clientSecret;
      if (!auth) return json({ error: 'invalid_client' }, 401);
      const pkce = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === it.challenge;
      if (!pkce || f.get('redirect_uri') !== it.redirect || f.get('grant_type') !== 'authorization_code') return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'at', token_type: 'Bearer', id_token: jwt(it.claims, it.key) });
    }
    return json({ error: 'not found' }, 404);
  }) as typeof fetch;
  const oapp = createApp(store, { rateLimitPerSecond: 1_000_000, oauthProviders: providers, oauthFetch: fakeFetch });

  let ipN = 100;
  /** navegador: guarda os cookies __Host-* que o servidor manda */
  class Browser {
    jar = new Map<string, string>();
    ip = `198.51.100.${ipN++}`;
    async go(path: string, init: { method?: string; body?: unknown } = {}) {
      const headers: Record<string, string> = { 'X-Forwarded-For': this.ip, 'Content-Type': 'application/json' };
      const cookies = [...this.jar].filter(([k]) => k !== 'csrf').map(([k, v]) => `${k}=${v}`);
      if (cookies.length) headers.Cookie = cookies.join('; ');
      if (this.jar.has('csrf')) headers['X-CSRF-Token'] = this.jar.get('csrf')!;
      const res = await oapp.request(path, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
      for (const c of res.headers.getSetCookie()) {
        const m = /^([^=]+)=([^;]*)/.exec(c)!;
        if (m[2]) this.jar.set(m[1], m[2]); else this.jar.delete(m[1]);
      }
      const text = await res.text();
      let body: any = text; try { body = JSON.parse(text); } catch { /* html */ }
      if (body?.data?.csrf) this.jar.set('csrf', body.data.csrf);
      return { status: res.status, body, headers: res.headers };
    }
    /** clica no botão, "aprova" no provedor com estas claims e volta ao callback */
    async login(p: ProviderId, claims: Record<string, unknown>, opts: { query?: string; key?: any; tamper?: (q: URLSearchParams) => void } = {}) {
      const r = await this.go(`/app/auth/${p}/start${opts.query ?? ''}`);
      assert.equal(r.status, 302, typeof r.body === 'string' ? r.body.slice(0, 200) : JSON.stringify(r.body));
      const loc = new URL(r.headers.get('location')!);
      const q = loc.searchParams;
      assert.equal(loc.origin + loc.pathname, providers[p].authorizationEndpoint);
      assert.equal(q.get('client_id'), providers[p].clientId);
      assert.equal(q.get('code_challenge_method'), 'S256');
      assert.equal(q.get('response_type'), 'code');
      assert.equal(q.get('scope'), 'openid email profile');
      assert.equal(q.get('redirect_uri'), `http://localhost/app/auth/${p}/callback`);
      const code = 'code_' + Math.random().toString(36).slice(2);
      issued.set(code, { p, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, key: opts.key,
        claims: { iss: `https://${p}.test`, aud: providers[p].clientId, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), nonce: q.get('nonce'), ...claims } });
      const back = new URLSearchParams({ code, state: q.get('state')! });
      opts.tamper?.(back);
      return this.go(`/app/auth/${p}/callback?${back}`);
    }
  }
  const okPage = (r: { status: number; body: any }) => { assert.equal(r.status, 200); assert.match(r.body, /Pronto!/); };
  const failPage = (r: { status: number; body: any }, code: string) => { assert.equal(r.status, 200); assert.match(r.body, new RegExp(`erro=${code}`)); };

  // botões e início do fluxo
  {
    const b = new Browser();
    assert.deepEqual((await b.go('/app/api/oauth/providers')).body.data.map((x: any) => x.id), ['google', 'gitmoon']);
    const r = await b.go('/app/auth/google/start');
    const set = r.headers.getSetCookie().join('\n');
    assert.match(set, /__Host-mp_oauth=[^;]+;.*HttpOnly/i);
    assert.match(set, /SameSite=Lax/i);
    assert.match(set, /Secure/i);
    failPage(await b.go('/app/auth/github/start'), 'indisponivel'); // provedor desconhecido: página de erro, sem redirecionar
    console.log('✔ OAuth: botões, PKCE S256, state, nonce e cookie Lax do fluxo');
  }
  // vários domínios (MARIAPAY_APP_URLS): o callback volta para o domínio onde o login começou
  {
    const prev = process.env.MARIAPAY_APP_URLS;
    process.env.MARIAPAY_APP_URLS = 'https://donamariapay.app, https://sniperpay-api-production.up.railway.app/';
    const at = async (host: string) => new URL((await oapp.request(`https://${host}/app/auth/google/start`, { headers: { 'X-Forwarded-For': '198.51.100.250', Host: host, 'X-Forwarded-Proto': 'https' } })).headers.get('location')!).searchParams.get('redirect_uri');
    assert.equal(await at('donamariapay.app'), 'https://donamariapay.app/app/auth/google/callback');
    assert.equal(await at('sniperpay-api-production.up.railway.app'), 'https://sniperpay-api-production.up.railway.app/app/auth/google/callback');
    const prevFixed = process.env.MARIAPAY_APP_URL;
    process.env.MARIAPAY_APP_URL = 'https://donamariapay.app';
    assert.equal(await at('evil.example'), 'https://donamariapay.app/app/auth/google/callback'); // domínio desconhecido: endereço fixo
    if (prevFixed === undefined) delete process.env.MARIAPAY_APP_URL; else process.env.MARIAPAY_APP_URL = prevFixed;
    if (prev === undefined) delete process.env.MARIAPAY_APP_URLS; else process.env.MARIAPAY_APP_URLS = prev;
    console.log('✔ OAuth: redirect_uri no mesmo domínio conhecido onde o login começou');
  }
  // state errado, sem cookie, cancelado
  {
    const b = new Browser();
    failPage(await b.login('google', { sub: 'g-x', email: 'x@exemplo.com', email_verified: true }, { tamper: q => q.set('state', 'outro') }), 'expirado');
    assert.equal(b.jar.has('__Host-mp_session'), false);
    const nb = new Browser();
    failPage(await nb.go('/app/auth/google/callback?code=abc&state=def'), 'expirado');
    failPage(await nb.go('/app/auth/google/callback?error=access_denied'), 'cancelado');
    console.log('✔ OAuth: state errado, sem cookie do fluxo e cancelamento são recusados');
  }
  // id_token adulterado: assinatura de outra chave, aud, nonce, exp ou iss errados
  {
    const calls = tokenCalls;
    failPage(await new Browser().login('google', { sub: 'g-bad', email: 'bad@exemplo.com', email_verified: true }, { key: wrongKey }), 'falhou');
    failPage(await new Browser().login('google', { sub: 'g-bad', email: 'bad@exemplo.com', email_verified: true, aud: 'outro-app' }), 'falhou');
    failPage(await new Browser().login('google', { sub: 'g-bad', email: 'bad@exemplo.com', email_verified: true, nonce: 'outro' }), 'falhou');
    failPage(await new Browser().login('google', { sub: 'g-bad', email: 'bad@exemplo.com', email_verified: true, exp: 1000 }), 'falhou');
    failPage(await new Browser().login('google', { sub: 'g-bad', email: 'bad@exemplo.com', email_verified: true, iss: 'https://gitmoon.test' }), 'falhou');
    assert.equal(tokenCalls - calls, 5);
    assert.equal(await store.findUserByEmail('bad@exemplo.com'), null);
    console.log('✔ OAuth: id_token com assinatura, aud, nonce, exp ou iss errados é recusado');
  }
  // Google com e-mail verificado igual ao de uma conta existente entra nessa conta
  {
    const b = new Browser();
    okPage(await b.login('google', { sub: 'g-ana', email: 'ANA@exemplo.com', email_verified: true, name: 'Ana Souza' }));
    assert.ok(b.jar.has('__Host-mp_session'));
    assert.ok(!b.jar.has('__Host-mp_oauth'));
    const me = (await b.go('/app/api/me')).body.data;
    assert.equal(me.merchant.id, merchantId);
    assert.equal(me.user.hasPassword, true);
    assert.deepEqual(me.user.logins.map((l: any) => l.provider), ['google']);
    assert.deepEqual(me.oauth, ['google', 'gitmoon']);
    // a senha continua valendo
    assert.equal((await new Browser().go('/app/api/login', { method: 'POST', body: { email: 'ana@exemplo.com', password: 'senha-da-ana-1' } })).status, 200);
    // segunda vez: acha pela identidade (provedor + sub), mesmo com outro e-mail no Google
    const b2 = new Browser();
    okPage(await b2.login('google', { sub: 'g-ana', email: 'ana.nova@exemplo.com', email_verified: true }));
    assert.equal((await b2.go('/app/api/me')).body.data.merchant.id, merchantId);
    console.log('✔ OAuth: e-mail verificado entra na conta existente; depois, pela identidade');
  }
  // Google sem e-mail verificado não entra nem cria conta
  {
    failPage(await new Browser().login('google', { sub: 'g-nv', email: 'ana@exemplo.com', email_verified: false }), 'email_nao_verificado');
    failPage(await new Browser().login('google', { sub: 'g-nv2', email: 'nova@exemplo.com', email_verified: false }), 'email_nao_verificado');
    assert.equal(await store.findUserByEmail('nova@exemplo.com'), null);
    console.log('✔ OAuth: e-mail não verificado é recusado');
  }
  // conta nova pelo Google: loja de teste com o nome da pessoa, sem senha e sem CPF/CNPJ
  {
    const b = new Browser();
    okPage(await b.login('google', { sub: 'g-caio', email: 'caio@exemplo.com', email_verified: true, name: 'Caio Lima' }));
    const me = (await b.go('/app/api/me')).body.data;
    assert.equal(me.merchant.name, 'Caio Lima');
    assert.equal(me.merchant.taxId, null);
    assert.equal(me.user.hasPassword, false);
    assert.equal(me.mode, 'test');
    assert.notEqual(me.merchant.id, merchantId);
    // modo de teste funciona sem CPF/CNPJ
    assert.equal((await b.go('/app/api/keys', { method: 'POST', body: { label: 'teste' } })).status, 201);
    let r = await b.go('/app/api/keys', { method: 'POST', body: { mode: 'live' } });
    assert.equal(r.status, 403); assert.match(r.body.error, /CPF ou CNPJ em Conta/);
    // senha não serve para conta sem senha
    r = await new Browser().go('/app/api/login', { method: 'POST', body: { email: 'caio@exemplo.com', password: 'qualquer-coisa' } });
    assert.equal(r.status, 401); assert.match(r.body.error, /Google/);
    // cadastro com o mesmo e-mail continua bloqueado
    assert.equal((await new Browser().go('/app/api/signup', { method: 'POST', body: { name: 'Outro', email: 'caio@exemplo.com', password: 'senha-forte-123', taxId: '529.982.247-25' } })).status, 409);
    // CPF/CNPJ em Conta, uma vez
    r = await b.go('/app/api/account', { method: 'POST', body: { taxId: '111.111.111-11' } });
    assert.equal(r.status, 400);
    r = await b.go('/app/api/account', { method: 'POST', body: { taxId: '529.982.247-25' } });
    assert.equal(r.status, 200); assert.equal(r.body.data.taxId, '52998224725');
    assert.equal((await b.go('/app/api/account', { method: 'POST', body: { taxId: '65.822.139/0001-66' } })).status, 409);
    r = await b.go('/app/api/keys', { method: 'POST', body: { mode: 'live' } });
    assert.equal(r.status, 403); assert.match(r.body.error, /aprovação/);
    assert.equal((await b.go('/app/api/account', { method: 'POST', body: { name: 'Doces do Caio' } })).body.data.name, 'Doces do Caio');
    console.log('✔ OAuth: conta nova de teste, CPF/CNPJ opcional e exigido antes de produção');
  }
  // GitMoon: e-mail não é confiável por padrão (cadastro sem confirmação) — não entra em conta existente
  {
    failPage(await new Browser().login('gitmoon', { sub: 'm-1', email: 'ana@exemplo.com', email_verified: true }), 'email_em_uso');
    const b = new Browser();
    okPage(await b.login('gitmoon', { sub: 'm-dora', email: 'dora@exemplo.com', email_verified: false, name: 'Dora' }));
    const me = (await b.go('/app/api/me')).body.data;
    assert.equal(me.merchant.name, 'Dora');
    assert.deepEqual(me.user.logins.map((l: any) => l.provider), ['gitmoon']);
    console.log('✔ GitMoon: Basic auth no token, conta nova, sem tomar conta existente pelo e-mail');
  }
  // Conectar o GitMoon a partir da Conta (com sessão) e entrar por ele depois
  {
    const b = new Browser();
    assert.equal((await b.go('/app/api/login', { method: 'POST', body: { email: 'ana@exemplo.com', password: 'senha-da-ana-1' } })).status, 200);
    failPage(await new Browser().go('/app/auth/gitmoon/start?link=1'), 'expirado'); // sem sessão não conecta
    okPage(await b.login('gitmoon', { sub: 'm-ana', email: 'ana@gitmoon.dev' }, { query: '?link=1' }));
    const me = (await b.go('/app/api/me')).body.data;
    assert.deepEqual(me.user.logins.map((l: any) => l.provider).sort(), ['gitmoon', 'google']);
    const b2 = new Browser();
    okPage(await b2.login('gitmoon', { sub: 'm-ana', email: 'ana@gitmoon.dev' }));
    assert.equal((await b2.go('/app/api/me')).body.data.merchant.id, merchantId);
    // a mesma conta GitMoon não pode ser ligada a outra loja
    const caio = new Browser();
    await caio.login('google', { sub: 'g-caio', email: 'caio@exemplo.com', email_verified: true });
    failPage(await caio.login('gitmoon', { sub: 'm-ana' }, { query: '?link=1' }), 'ja_ligado');
    console.log('✔ OAuth: conectar provedor pela Conta e entrar por ele');
  }
  // Android: login no navegador do sistema, volta ao app com código de uso único preso ao PKCE do app
  {
    const verifier = 'v'.repeat(20) + Math.random().toString(36).slice(2).padEnd(30, 'x');
    const cc = createHash('sha256').update(verifier).digest('base64url');
    const tab = new Browser(); // Custom Tab (cookies do Chrome)
    failPage(await tab.go('/app/auth/google/start?platform=android'), 'falhou'); // sem o desafio do app
    const r = await tab.login('google', { sub: 'g-caio', email: 'caio@exemplo.com', email_verified: true }, { query: `?platform=android&cc=${cc}` });
    assert.equal(r.status, 200);
    assert.ok(!tab.jar.has('__Host-mp_session')); // a sessão não fica no navegador
    const m = /com\.vertal\.mariapay:\/\/auth\/callback\?code=([\w-]+)/.exec(r.body);
    assert.ok(m, r.body);
    assert.match(r.body, /intent:\/\/auth\/callback\?code=[\w-]+#Intent;scheme=com\.vertal\.mariapay;package=com\.vertal\.mariapay;end/);
    const webview = new Browser();
    let h = await webview.go('/app/api/oauth/handoff', { method: 'POST', body: { code: m![1], verifier } });
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.equal((await webview.go('/app/api/me')).body.data.user.email, 'caio@exemplo.com');
    // uso único
    h = await new Browser().go('/app/api/oauth/handoff', { method: 'POST', body: { code: m![1], verifier } });
    assert.equal(h.status, 401);
    // outro app que interceptar o código não tem o verificador
    const r2 = await new Browser().login('google', { sub: 'g-caio', email: 'caio@exemplo.com', email_verified: true }, { query: `?platform=android&cc=${cc}` });
    const code2 = /auth\/callback\?code=([\w-]+)/.exec(r2.body)![1];
    h = await new Browser().go('/app/api/oauth/handoff', { method: 'POST', body: { code: code2, verifier: 'w'.repeat(50) } });
    assert.equal(h.status, 401);
    h = await new Browser().go('/app/api/oauth/handoff', { method: 'POST', body: { code: code2, verifier } });
    assert.equal(h.status, 401); // já queimado pela tentativa errada
    // erro no Android volta ao app com o motivo
    const r3 = await new Browser().login('gitmoon', { sub: 'm-x', email: 'ana@exemplo.com' }, { query: `?platform=android&cc=${cc}` });
    assert.match(r3.body, /com\.vertal\.mariapay:\/\/auth\/callback\?erro=email_em_uso/);
    console.log('✔ Android: Custom Tabs + código de uso único com PKCE do app');
  }
  // service worker não intercepta /app/auth
  assert.match((await new Client().get('/app/sw.js')).body, /\/app\/auth\//);
}

console.log('\n🎯 App do lojista ok');
