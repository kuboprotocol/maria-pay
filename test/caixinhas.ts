// Caixinhas: conta com até 10 caixinhas (cada uma é um lojista), limite, marcação das cobranças por caixinha,
// saldos separados, chaves e webhooks por caixinha, mover dinheiro (livro-caixa), extrato, avisos e admin.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.ADMIN_TOKEN = 'adm_' + 'c'.repeat(40);
const { createApp } = await import('../src/app.js');
const { MemoryStore, CaixinhaError, MAX_CAIXINHAS, ownAccountId } = await import('../src/store.js');

const store = new MemoryStore();
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });
const ADMIN = process.env.ADMIN_TOKEN!;

type Res = { status: number; body: any };
class Client {
  cookie = ''; csrf = '';
  constructor(public ip: string) {}
  async req(method: string, path: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': this.ip };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const m = /__Host-mp_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
    if (m) this.cookie = m[1] ? `__Host-mp_session=${m[1]}` : '';
    const j: any = await res.json().catch(() => null);
    if (j?.data?.csrf) this.csrf = j.data.csrf;
    return { status: res.status, body: j };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b: unknown = {}) => this.req('POST', p, b);
}
const api = async (method: string, path: string, key: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};

// webhooks recebidos (servidor local)
const hits: { path: string; body: any }[] = [];
const hook = createServer((req, res) => {
  let b = ''; req.on('data', d => (b += d));
  req.on('end', () => { hits.push({ path: new URL(req.url!, 'http://x').pathname, body: JSON.parse(b || 'null') }); res.end('ok'); });
}).listen(4031);
const waitHits = async (n: number) => { for (let i = 0; i < 100 && hits.length < n; i++) await new Promise(r => setTimeout(r, 20)); };

// ---------- conta com a caixinha principal ----------
const vertal = new Client('198.51.100.10');
let r = await vertal.post('/app/api/signup', { name: 'Splittpeças', email: 'vertal@exemplo.com', password: 'senha-vertal-1', taxId: '65.822.139/0001-66' });
assert.equal(r.status, 201, JSON.stringify(r.body));
const splitt = r.body.data.merchant.id as string;
r = await vertal.get('/app/api/me');
assert.equal(r.body.data.account.caixinhas, 1);
assert.equal(r.body.data.account.limit, 10);
assert.equal(r.body.data.caixinha.id, splitt);
assert.equal(r.body.data.caixinha.main, true);
const accountId = r.body.data.account.id as string;
assert.equal(accountId, ownAccountId(splitt), 'cadastro novo ganha a conta própria acc_<sufixo>');
r = await vertal.get('/app/api/caixinhas');
assert.equal(r.status, 200);
assert.equal(r.body.data.caixinhas.length, 1);
assert.equal(r.body.data.caixinhas[0].open, true);
console.log('✔ Cadastro cria a conta com a primeira caixinha');

// ---------- criar e renomear, limite de 10 ----------
r = await vertal.post('/app/api/caixinhas', { name: 'D' });
assert.equal(r.status, 400); assert.match(r.body.error, /2 letras/);
r = await vertal.post('/app/api/caixinhas', { name: 'Dona Maria Pix' });
assert.equal(r.status, 201);
const dmp = r.body.data.id as string;
r = await vertal.post('/app/api/caixinhas', { name: 'dona maria pix' });
assert.equal(r.status, 409, 'nome repetido'); assert.match(r.body.error, /mesmo nome|esse nome/);
for (let i = 3; i <= MAX_CAIXINHAS; i++) assert.equal((await vertal.post('/app/api/caixinhas', { name: `Negócio ${i}` })).status, 201);
r = await vertal.post('/app/api/caixinhas', { name: 'Negócio 11' });
assert.equal(r.status, 409); assert.match(r.body.error, /10 caixinhas/);
r = await vertal.get('/app/api/caixinhas');
assert.equal(r.body.data.caixinhas.length, 10);
assert.equal(r.body.data.canCreate, false);
// o próprio store também barra (o banco barra com trigger na migração 008)
await assert.rejects(store.createMerchant({ id: 'mer_extra', name: 'Extra', webhookUrl: null, webhookSecret: 'x', accountId }), (e: any) => e instanceof CaixinhaError && e.code === 'limite');
r = await vertal.post(`/app/api/caixinhas/${encodeURIComponent((r.body.data.caixinhas as any[])[9].id)}/rename`, { name: 'Reserva' });
assert.equal(r.status, 200); assert.equal(r.body.data.name, 'Reserva');
r = await vertal.post(`/app/api/caixinhas/${dmp}/rename`, { name: 'Reserva' });
assert.equal(r.status, 409);
r = await vertal.post(`/app/api/caixinhas/${dmp}/rename`, { name: 'Dona Maria Pix', logoUrl: 'http://inseguro.com/a.png' });
assert.equal(r.status, 400);
r = await vertal.post(`/app/api/caixinhas/${dmp}/rename`, { name: 'Dona Maria Pix', logoUrl: 'https://donamariapay.app/logo.png' });
assert.equal(r.status, 200);
assert.equal((await store.getMerchant(dmp))!.brand!.logoUrl, 'https://donamariapay.app/logo.png');
console.log('✔ Criar, renomear e logo; limite de 10 caixinhas (API e store)');

// ---------- outra conta não vê nem abre as caixinhas da Vertal ----------
const ana = new Client('198.51.100.20');
r = await ana.post('/app/api/signup', { name: 'Doces da Ana', email: 'ana@exemplo.com', password: 'senha-da-ana-1', taxId: '529.982.247-25' });
assert.equal(r.status, 201);
const anaMer = r.body.data.merchant.id as string;
assert.equal((await ana.post(`/app/api/caixinhas/${splitt}/open`)).status, 404);
assert.equal((await ana.get(`/app/api/caixinhas/${splitt}/statement`)).status, 404);
assert.equal((await ana.post(`/app/api/caixinhas/${splitt}/rename`, { name: 'Hack' })).status, 404);
assert.equal((await ana.post('/app/api/caixinhas/transfer', { from: splitt, to: anaMer, amount: 100 })).status, 404);
assert.equal((await ana.get('/app/api/caixinhas')).body.data.caixinhas.length, 1);
console.log('✔ Isolamento: outra conta não abre, não lê e não move dinheiro das caixinhas da Vertal');

// ---------- cobranças marcadas pela caixinha aberta; saldo separado ----------
const charge = async (c: Client, amount: number, description: string) => {
  const x = await c.post('/app/api/charges', { method: 'PIX', amount, description });
  assert.equal(x.status, 201, JSON.stringify(x.body));
  assert.equal((await c.post(`/app/api/charges/${x.body.data.id}/simulate-payment`)).status, 200);
  return x.body.data;
};
const c1 = await charge(vertal, 10_000, 'Peça 1');                   // Splittpeças (aberta)
assert.equal(c1.caixinhaId, splitt, 'cobrança marcada com a caixinha');
assert.equal((await store.getChargePublic(c1.id))!.merchantId, splitt);
r = await vertal.post(`/app/api/caixinhas/${dmp}/open`);
assert.equal(r.status, 200);
r = await vertal.get('/app/api/me');
assert.equal(r.body.data.merchant.id, dmp); assert.equal(r.body.data.caixinha.main, false);
const c2 = await charge(vertal, 2_500, 'Lojinha 1');                  // Dona Maria Pix (aberta)
assert.equal(c2.caixinhaId, dmp);
// lista de cobranças só da caixinha aberta
r = await vertal.get('/app/api/charges');
assert.deepEqual(r.body.data.map((x: any) => x.id), [c2.id]);
// detalhe de cobrança de outra caixinha: não aparece na aberta
assert.equal((await vertal.get(`/app/api/charges/${c1.id}`)).status, 404);
r = await vertal.get('/app/api/caixinhas');
const bal = (id: string) => (r.body.data.caixinhas as any[]).find(x => x.id === id).balance;
assert.equal(bal(splitt).net, 10_000 - 99);
assert.equal(bal(dmp).net, 2_500 - 99);
assert.equal(r.body.data.total.net, 10_000 - 99 + 2_500 - 99);
assert.equal(r.body.data.total.fees, 198);
assert.equal(r.body.data.current, dmp);
console.log('✔ Cobrança e taxa marcadas com a caixinha aberta; saldo por caixinha e total da conta');

// ---------- chaves de API e webhooks por caixinha ----------
// chave criada com a caixinha Dona Maria Pix aberta é dessa caixinha
r = await vertal.post('/app/api/keys', { label: 'Dona Maria Pix' });
assert.equal(r.status, 201);
const dmpKey = r.body.data.key as string;
r = await vertal.post('/app/api/webhooks', { name: 'DMP', endpoint: 'http://localhost:4031/dmp', events: ['transparent.completed'] });
assert.equal(r.status, 200, JSON.stringify(r.body));
await vertal.post(`/app/api/caixinhas/${splitt}/open`);
r = await vertal.post('/app/api/keys', { label: 'Splittpeças' });
const splittKey = r.body.data.key as string;
r = await vertal.post('/app/api/webhooks', { name: 'Splitt', endpoint: 'http://localhost:4031/splitt', events: ['transparent.completed'] });
assert.equal(r.status, 200);
// v1: webhook antigo por caixinha também
assert.equal((await api('PUT', '/v1/merchant/webhook', splittKey, { url: 'http://localhost:4031/splitt-v1' })).status, 200);
r = await api('GET', '/v1/caixinha', dmpKey);
assert.equal(r.body.data.id, dmp); assert.equal(r.body.data.name, 'Dona Maria Pix'); assert.equal(r.body.data.accountId, accountId);
assert.equal(r.body.data.balance, 2_500 - 99);
hits.length = 0;
// pagamento pela chave da Dona Maria Pix (v2 transparente) → só o webhook dela
r = await api('POST', '/v2/transparents/create', dmpKey, { method: 'PIX', data: { amount: 1_000, description: 'Pedido DMP' } });
assert.equal(r.status, 200, JSON.stringify(r.body));
const t1 = r.body.data.id as string;
assert.equal((await store.getChargePublic(t1))!.merchantId, dmp);
assert.equal((await api('POST', `/v2/transparents/simulate-payment?id=${t1}`, dmpKey, {})).status, 200);
await waitHits(1);
await new Promise(res => setTimeout(res, 100));
assert.deepEqual(hits.map(h => h.path), ['/dmp'], 'só o webhook da caixinha dona do pagamento');
assert.equal(hits[0].body.data.caixinha.id, dmp);
assert.equal(hits[0].body.data.caixinha.name, 'Dona Maria Pix');
assert.equal(hits[0].body.data.caixinha.accountId, accountId);
// pagamento v1 pela chave da Splittpeças → webhook v1 dela, com a caixinha no corpo
hits.length = 0;
r = await api('POST', '/v1/pix/charges', splittKey, { amount: 3_000, description: 'Peça 2' });
assert.equal(r.body.data.caixinhaId, splitt);
await api('POST', `/v1/pix/charges/${r.body.data.id}/simulate-payment`, splittKey, {});
await waitHits(1);
await new Promise(res => setTimeout(res, 100));
assert.deepEqual(hits.map(h => h.path), ['/splitt-v1']);
assert.equal(hits[0].body.event, 'charge.paid');
assert.equal(hits[0].body.data.caixinha.name, 'Splittpeças');
assert.equal(hits[0].body.data.caixinhaId, splitt);
console.log('✔ Chaves e webhooks por caixinha: o aviso vai só para a caixinha dona do pagamento, com o nome dela');

// ---------- avisos "Entrou R$ X na caixinha Y" ----------
r = await vertal.get('/app/api/caixinhas/news');
assert.deepEqual(r.body.data.items, []);
const since = r.body.data.now as string;
await new Promise(res => setTimeout(res, 5));
await api('POST', `/v1/pix/charges/${(await api('POST', '/v1/pix/charges', dmpKey, { amount: 4_550 })).body.data.id}/simulate-payment`, dmpKey, {});
r = await vertal.get(`/app/api/caixinhas/news?since=${encodeURIComponent(since)}`);
assert.equal(r.body.data.items.length, 1);
assert.equal(r.body.data.items[0].text, 'Entrou R$\u00a045,50 na caixinha Dona Maria Pix');
assert.equal(r.body.data.items[0].caixinha.id, dmp);
// a outra conta não recebe avisos da Vertal
r = await ana.get(`/app/api/caixinhas/news?since=${encodeURIComponent(since)}`);
assert.equal(r.body.data.items.length, 0);
console.log('✔ Avisos com o nome da caixinha, só para a própria conta');

// ---------- mover dinheiro entre caixinhas (livro-caixa) ----------
const netOf = async (id: string) => (await store.summary(id, 'test')).net;
const splittBefore = await netOf(splitt), dmpBefore = await netOf(dmp);
r = await vertal.post('/app/api/caixinhas/transfer', { from: dmp, to: splitt, amount: dmpBefore + 1 });
assert.equal(r.status, 400); assert.match(r.body.error, /não tem saldo/);
r = await vertal.post('/app/api/caixinhas/transfer', { from: dmp, to: dmp, amount: 100 });
assert.equal(r.status, 400);
r = await vertal.post('/app/api/caixinhas/transfer', { from: dmp, to: splitt, amount: 1_000, note: 'acerto' });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.equal(await netOf(dmp), dmpBefore - 1_000);
assert.equal(await netOf(splitt), splittBefore + 1_000);
const sDmp = await store.summary(dmp, 'test');
assert.equal(sDmp.transfersOut, 1_000); assert.equal(sDmp.transfersIn, 0);
// o total da conta não muda com movimento interno
r = await vertal.get('/app/api/caixinhas');
assert.equal(r.body.data.total.net, splittBefore + dmpBefore);
// extratos: as duas pontas
r = await vertal.get(`/app/api/caixinhas/${dmp}/statement`);
assert.equal(r.status, 200);
const eDmp = r.body.data.entries as any[];
assert.ok(eDmp.some(e => e.type === 'movido_daqui' && e.net === -1_000 && e.otherCaixinha.name === 'Splittpeças' && e.note === 'acerto'));
assert.ok(eDmp.some(e => e.type === 'entrada' && e.chargeId === c2.id && e.amount === 2_500 && e.fee === 99));
assert.equal(r.body.data.balance.net, dmpBefore - 1_000);
assert.equal(eDmp.reduce((s, e) => s + e.net, 0), r.body.data.balance.net, 'extrato soma o saldo');
r = await vertal.get(`/app/api/caixinhas/${splitt}/statement`);
assert.ok((r.body.data.entries as any[]).some(e => e.type === 'movido_para_ca' && e.net === 1_000 && e.otherCaixinha.name === 'Dona Maria Pix'));
// /v1/merchant/balance mostra o que foi movido
r = await api('GET', '/v1/merchant/balance', dmpKey);
assert.equal(r.body.data.transfersOut, 1_000); assert.equal(r.body.data.net, dmpBefore - 1_000);
// reembolso respeita o saldo depois do movimento: tira tudo da DMP e tenta reembolsar
await vertal.post('/app/api/caixinhas/transfer', { from: dmp, to: splitt, amount: await netOf(dmp) });
assert.equal(await netOf(dmp), 0);
r = await api('POST', '/v2/transparents/refund', dmpKey, { id: t1 });
assert.equal(r.status, 400); assert.match(r.body.error, /Saldo insuficiente/);
// movimento é da conta: caixinha de fora não entra
assert.equal((await vertal.post('/app/api/caixinhas/transfer', { from: splitt, to: anaMer, amount: 100 })).status, 404);
console.log('✔ Mover dinheiro: confere saldo, registra nas duas caixinhas, total igual, reembolso respeita o saldo');

// ---------- caixinha tirada da conta: a sessão volta para a principal ----------
await vertal.post(`/app/api/caixinhas/${dmp}/open`);
const other = ownAccountId('mer_fora');
await store.createAccount({ id: other, name: 'Outra', taxId: null, createdAt: new Date() });
await store.moveMerchantToAccount(dmp, other);
r = await vertal.get('/app/api/me');
assert.equal(r.body.data.merchant.id, splitt, 'caixinha que saiu da conta não fica aberta');
await store.moveMerchantToAccount(dmp, accountId);
console.log('✔ Sessão volta para a caixinha principal se a aberta sair da conta');

// ---------- admin: conta da Vertal e ligar lojistas existentes ----------
const adm = (method: string, path: string, body?: unknown) => api(method, `/admin${path}`, ADMIN, body);
assert.equal((await api('POST', '/admin/accounts', 'errado', { name: 'X' })).status, 403);
r = await adm('POST', '/accounts', { name: 'Vertal Company', taxId: '65.822.139/0001-66' });
assert.equal(r.status, 201);
const vtl = r.body.data.accountId as string;
assert.equal((await store.getAccount(vtl))!.taxId, '65822139000166');
// dois lojistas que já existem (com chave e saldo) viram caixinhas
const a1 = await adm('POST', '/merchants', { name: 'Splittpeças (API)', live: false });
const a2 = await adm('POST', '/merchants', { name: 'Dona Maria Pix (API)', live: false });
const k1 = a1.body.data.apiKeys.test as string;
await api('POST', `/v1/pix/charges/${(await api('POST', '/v1/pix/charges', k1, { amount: 5_000 })).body.data.id}/simulate-payment`, k1, {});
r = await adm('GET', `/merchants/${a1.body.data.merchantId}/account`);
assert.equal(r.body.data.accountId, ownAccountId(a1.body.data.merchantId));
for (const m of [a1, a2]) assert.equal((await adm('POST', `/accounts/${vtl}/caixinhas`, { merchantId: m.body.data.merchantId })).status, 200);
r = await adm('GET', `/accounts/${vtl}`);
assert.deepEqual(r.body.data.caixinhas.map((x: any) => x.name).sort(), ['Dona Maria Pix (API)', 'Splittpeças (API)']);
// a chave continua a mesma e o saldo continua na caixinha
assert.equal((await api('GET', '/v1/caixinha', k1)).body.data.accountId, vtl);
assert.equal((await api('GET', '/v1/caixinha', k1)).body.data.balance, 5_000 - 99);
// loja nova direto na conta
r = await adm('POST', '/merchants', { name: 'Terceira', live: false, accountId: vtl });
assert.equal(r.status, 201);
assert.equal((await store.getMerchant(r.body.data.merchantId))!.accountId, vtl);
assert.equal((await adm('POST', '/merchants', { name: 'Loja X', accountId: 'acc_naoexiste' })).status, 404);
// limite também no admin
for (let i = 4; i <= MAX_CAIXINHAS; i++) assert.equal((await adm('POST', '/merchants', { name: `Loja ${i}`, live: false, accountId: vtl })).status, 201);
assert.equal((await adm('POST', '/merchants', { name: 'Loja 11', live: false, accountId: vtl })).status, 409);
assert.equal((await adm('POST', `/accounts/${vtl}/caixinhas`, { merchantId: anaMer })).status, 409);
console.log('✔ Admin: conta Vertal, ligar lojistas existentes (chave e saldo intactos), limite de 10');

// ---------- lojista antigo sem conta (de antes da 008) ganha a conta própria na hora ----------
store.merchants.set('mer_antigo', { id: 'mer_antigo', name: 'Antigo', webhookUrl: null, webhookSecret: 'x', accountId: null });
assert.equal(await store.ensureAccount('mer_antigo'), 'acc_antigo');
assert.equal((await store.listCaixinhas('acc_antigo')).length, 1);
console.log('✔ Lojista de antes da migração vira a caixinha única da própria conta');

hook.close();
console.log('\n🎯 Caixinhas ok');
process.exit(0);
