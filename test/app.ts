// App do lojista (/app): cadastro, entrada, sessão, CSRF, limite de tentativas, cobranças, links, chaves e webhooks.
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { MemoryStore } from '../src/store.js';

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
  assert.equal(man.body.name, 'Maria Pay');
  assert.ok(man.body.icons.some((i: any) => i.sizes === '512x512'));
  const sw = await c.get('/app/sw.js');
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('service-worker-allowed'), '/app');
  assert.match(sw.body, /\/app\/api/);
  assert.equal((await c.get('/app/app.js?v=1')).status, 200);
  assert.equal((await c.get('/app/app.css?v=1')).status, 200);
  // a página do app não recebe o CORS aberto da API
  assert.equal(page.headers.get('access-control-allow-origin'), null);
  assert.equal((await c.get('/')).body.name, 'Maria Pay'); // rota antiga intacta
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
  assert.equal(b.body.data.gross, 2500); assert.equal(b.body.data.fees, 99); assert.equal(b.body.data.net, 2401);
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

console.log('\n🎯 App do lojista ok');
