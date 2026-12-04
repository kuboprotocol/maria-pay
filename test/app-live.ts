// Painel /app em Produção (Teste/Produção): só lojas aprovadas; Pix real pelo roteador (InfinitePay falsa em memória).
// Nenhuma chamada sai para a internet.
import assert from 'node:assert/strict';

for (const k of ['PIX_PROVIDER', 'BOLETO_PROVIDER', 'PSP_PROVIDER', 'DATABASE_URL', 'WOOVI_APP_ID', 'INTER_CLIENT_ID', 'CORA_CLIENT_ID', 'PIX_ROUTER_ENABLED', 'PIX_ROUTER_CREDENTIALS_KEY']) delete process.env[k];
Object.assign(process.env, { PIX_PROVIDER: 'static', PIX_KEY: '65822139000166', PSP_WEBHOOK_TOKEN: 'tok-live', PUBLIC_URL: 'https://pay.exemplo.com.br', ADMIN_TOKEN: 'adm-live-123' });

const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { rand } = await import('../src/ids.js');
const { parseKey } = await import('../src/pix-router/crypto.js');
const { createPixRouter } = await import('../src/pix-router/router.js');
const { MemoryRouterStore } = await import('../src/pix-router/store.js');
const { INFINITEPAY_BASE_URL } = await import('../src/pix-router/infinitepay.js');

// ---------- InfinitePay falsa ----------
const ipReqs: { path: string; body: any }[] = [];
const ipLinks = new Map<string, { amount: number; paid: boolean; slug: string; tnsu: string; handle: string }>();
const ipFetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  assert.ok(url.startsWith(INFINITEPAY_BASE_URL), url);
  const path = url.slice(INFINITEPAY_BASE_URL.length);
  const body = init.body ? JSON.parse(init.body) : {};
  ipReqs.push({ path, body });
  const r = (status: number, b: unknown) => ({ status, text: async () => JSON.stringify(b) });
  if (path === '/links') {
    const slug = `inv${rand(8)}`;
    ipLinks.set(body.order_nsu, { amount: body.items[0].price, paid: false, slug, tnsu: '', handle: body.handle });
    return r(200, { url: `https://checkout.infinitepay.io/${body.handle}/${slug}`, slug });
  }
  if (path === '/payment_check') {
    const l = ipLinks.get(body.order_nsu);
    const match = !!l && l.handle === body.handle && l.slug === body.slug && l.tnsu === body.transaction_nsu;
    if (!match || !l!.paid) return r(200, { success: match, paid: false });
    return r(200, { success: true, paid: true, amount: l!.amount, paid_amount: l!.amount, installments: 1, capture_method: 'pix' });
  }
  return r(404, { message: 'not found' });
};

const store = new MemoryStore();
const routerStore = new MemoryRouterStore();
const owner: string[] = [];
const router = createPixRouter(routerStore, {
  merchantIds: owner, credentialsKey: parseKey(Buffer.alloc(32, 9).toString('base64')), timeoutMs: 500, failover: true, defaultProvider: 'infinitepay',
  woovi: { env: 'sandbox' }, infinitepay: { fetch: ipFetch },
});
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, pixRouter: router, pollMerchantIds: owner });

type Res = { status: number; body: any };
class Client {
  cookie = ''; csrf = ''; live = false;
  constructor(public ip: string) {}
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': this.ip, ...(this.live ? { 'X-MP-Mode': 'live' } : {}), ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const m = /__Host-mp_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
    if (m) this.cookie = m[1] ? `__Host-mp_session=${m[1]}` : '';
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* html */ }
    if (parsed?.data?.csrf) this.csrf = parsed.data.csrf;
    return { status: res.status, body: parsed };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
}

// Loja do dono (aprovada, faixa owner, InfinitePay no roteador) e uma loja comum (sem aprovação)
const dono = new Client('203.0.113.70');
let r = await dono.post('/app/api/signup', { name: 'Loja do Dono', email: 'dono@exemplo.com', password: 'segredo-forte-1', taxId: '529.982.247-25' });
assert.equal(r.status, 201);
const donoId = r.body.data.merchant.id as string;
const outra = new Client('203.0.113.71');
r = await outra.post('/app/api/signup', { name: 'Outra Loja', email: 'outra@exemplo.com', password: 'segredo-forte-1', taxId: '111.444.777-35' });
const outraId = r.body.data.merchant.id as string;

// teste: cria uma cobrança de teste antes de qualquer aprovação (fica só no modo de teste)
r = await dono.post('/app/api/charges', { method: 'PIX', amount: 150, description: 'Teste' });
assert.equal(r.status, 201); assert.equal(r.body.data.devMode, true);
const testId = r.body.data.id as string;

// ---------- sem aprovação: Produção bloqueada, nada muda ----------
{
  outra.live = true;
  r = await outra.get('/app/api/charges');
  assert.equal(r.status, 403); assert.match(r.body.error, /Produção ainda não liberada/);
  r = await outra.post('/app/api/charges', { method: 'PIX', amount: 500 });
  assert.equal(r.status, 403);
  outra.live = false;
  r = await outra.get('/app/api/me');
  assert.equal(r.body.data.merchant.liveEnabled, false); assert.equal(r.body.data.mode, 'test');
  r = await outra.post('/app/api/charges', { method: 'PIX', amount: 150 });
  assert.equal(r.status, 201); assert.equal(r.body.data.devMode, true, 'loja não aprovada segue no teste como antes');
  dono.live = true;
  assert.equal((await dono.get('/app/api/charges')).status, 403, 'antes da aprovação nem o dono entra em Produção');
  dono.live = false;
}
console.log('✔ Sem aprovação: Produção bloqueada (403) e o painel segue só em teste');

// ---------- aprovada: Teste/Produção separados ----------
await store.setMerchantLiveApproved(donoId, true);
await store.updateMerchantFeeTier(donoId, 'owner');
dono.live = true;
{
  r = await dono.get('/app/api/me');
  assert.equal(r.body.data.merchant.liveEnabled, true); assert.equal(r.body.data.mode, 'live'); assert.equal(r.body.data.merchant.pixFee, 0);
  r = await dono.get('/app/api/charges');
  assert.equal(r.status, 200); assert.equal(r.body.data.length, 0, 'Produção não mostra cobranças de teste');
  assert.equal((await dono.get(`/app/api/charges/${testId}`)).status, 404, 'cobrança de teste não abre em Produção');
  // loja aprovada mas fora do roteador: não cria Pix real (nem cai no caminho antigo)
  r = await dono.post('/app/api/charges', { method: 'PIX', amount: 500 });
  assert.equal(r.status, 400); assert.match(r.body.error, /ainda não está liberado/);
  assert.equal((await store.listCharges(donoId, 'live', { limit: 10 })).length, 0);
}
owner.push(donoId);
await router.putAccount(donoId, 'live', 'infinitepay', { handle: 'laercio-borges-9km' });
console.log('✔ Aprovada: Produção separada do teste; sem conta no roteador, Pix real recusado');

// ---------- Pix real pelo painel ----------
let liveId = '';
{
  r = await dono.post('/app/api/charges', { method: 'PIX', amount: 199 });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'Pix real a partir de R$ 2,00.');
  r = await dono.post('/app/api/charges', { method: 'BOLETO', amount: 2000, customer: { name: 'Ana', taxId: '52998224725' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Boleto real/);
  const before = ipReqs.length;
  r = await dono.post('/app/api/charges', { method: 'PIX', amount: 200, description: 'Primeira venda real' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = r.body.data;
  liveId = v.id;
  assert.equal(v.devMode, false); assert.equal(v.status, 'PENDING'); assert.equal(v.fee, 0, 'faixa owner: Pix R$ 0,00'); assert.equal(v.netAmount, 200);
  assert.equal(v.routing.provider, 'infinitepay');
  assert.match(v.paymentUrl, /^https:\/\/checkout\.infinitepay\.io\/laercio-borges-9km\//);
  assert.equal(v.brCodeBase64, undefined);
  const link = ipReqs.slice(before).find(x => x.path === '/links')!;
  assert.equal(link.body.handle, 'laercio-borges-9km'); assert.equal(link.body.items[0].price, 200);
  const row = (await store.getChargePublic(liveId))!;
  assert.equal(row.mode, 'live'); assert.equal(row.provider, 'infinitepay');
  assert.ok(row.expiresAt.getTime() - row.createdAt.getTime() >= 23 * 3600_000, 'Pix real do painel vale 24 h');
  // lista, detalhe e saldo de Produção
  r = await dono.get('/app/api/charges');
  assert.deepEqual(r.body.data.map((c: any) => c.id), [liveId]);
  r = await dono.get(`/app/api/charges/${liveId}`);
  assert.equal(r.body.data.status, 'PENDING'); assert.equal(r.body.data.paymentUrl, `https://pay.exemplo.com.br/pay/${liveId}`);
  r = await dono.get('/app/api/balance');
  assert.equal(r.body.data.pendingCount, 1); assert.equal(r.body.data.pendingAmount, 200); assert.equal(r.body.data.gross, 0);
  // teste continua com a sua cobrança
  dono.live = false;
  r = await dono.get('/app/api/charges');
  assert.deepEqual(r.body.data.map((c: any) => c.id), [testId]);
  assert.equal((await dono.get(`/app/api/charges/${liveId}`)).status, 404, 'cobrança real não abre no teste');
  assert.equal((await dono.post(`/app/api/charges/${liveId}/simulate-payment`)).status, 404, 'nem simula pelo teste');
  dono.live = true;
  // ações que não valem para venda real
  r = await dono.post(`/app/api/charges/${liveId}/simulate-payment`);
  assert.equal(r.status, 403);
  r = await dono.post(`/app/api/charges/${liveId}/cancel`);
  assert.equal(r.status, 400); assert.match(r.body.error, /não cancela pelo painel/);
  assert.equal((await store.getChargePublic(liveId))!.status, 'PENDING');
}
console.log('✔ Pix real pelo painel: mínimo R$ 2,00, só Pix, InfinitePay (handle do dono), taxa R$ 0,00, link para compartilhar');

// ---------- Verificar pagamento ----------
{
  dono.live = false;
  assert.equal((await dono.post(`/app/api/charges/${testId}/check`)).status, 400, 'só em Produção');
  dono.live = true;
  const checks = () => ipReqs.filter(x => x.path === '/payment_check').length;
  let n = checks();
  r = await dono.post(`/app/api/charges/${liveId}/check`);
  assert.equal(r.status, 200); assert.equal(r.body.data.status, 'PENDING');
  assert.deepEqual(r.body.data.check, { provider: 'infinitepay', confirmable: false });
  assert.equal(checks(), n, 'sem slug/transaction_nsu não chama o payment_check');
  // comprador pagou; o webhook chegou mas a confirmação falhou (InfinitePay fora): dados guardados, ainda pendente
  const row = (await store.getChargePublic(liveId))!;
  const l = ipLinks.get(row.txid)!;
  Object.assign(l, { paid: true, tnsu: `tx-${rand(10)}` });
  await router.rememberProviderData(liveId, { invoice_slug: l.slug, transaction_nsu: l.tnsu });
  n = checks();
  r = await dono.post(`/app/api/charges/${liveId}/check`);
  assert.equal(r.status, 200); assert.equal(r.body.data.status, 'PAID'); assert.equal(r.body.data.check.confirmable, true);
  assert.equal(checks(), n + 1, 'chamou o payment_check');
  r = await dono.get('/app/api/balance');
  assert.equal(r.body.data.gross, 200); assert.equal(r.body.data.fees, 0); assert.equal(r.body.data.net, 200);
  r = await dono.post(`/app/api/charges/${liveId}/refund`);
  assert.equal(r.status, 400); assert.match(r.body.error, /app da InfinitePay/);
}
console.log('✔ Verificar pagamento: payment_check só com slug + transaction_nsu; pago entra no saldo de Produção');

// ---------- conferência periódica ----------
{
  r = await dono.post('/app/api/charges', { method: 'PIX', amount: 350, description: 'Segunda' });
  const id2 = r.body.data.id as string;
  r = await dono.post('/app/api/charges', { method: 'PIX', amount: 400, description: 'Sem webhook' });
  const id3 = r.body.data.id as string;
  const checks = () => ipReqs.filter(x => x.path === '/payment_check').length;
  let n = checks();
  assert.equal(await app.pollRoutedPix(), 0);
  assert.equal(checks(), n, 'nada a conferir sem dados do webhook');
  const row = (await store.getChargePublic(id2))!;
  const l = ipLinks.get(row.txid)!;
  Object.assign(l, { paid: true, tnsu: `tx-${rand(10)}` });
  await router.rememberProviderData(id2, { invoice_slug: l.slug, transaction_nsu: l.tnsu });
  n = checks();
  assert.equal(await app.pollRoutedPix(), 1);
  assert.equal(checks(), n + 1, 'um payment_check, só da cobrança com dados');
  assert.equal((await store.getChargePublic(id2))!.status, 'PAID');
  assert.equal((await store.getChargePublic(id3))!.status, 'PENDING');
  // mais de 24 h: fica de fora
  const row3 = (await store.getChargePublic(id3))!;
  const l3 = ipLinks.get(row3.txid)!;
  Object.assign(l3, { paid: true, tnsu: `tx-${rand(10)}` });
  await router.rememberProviderData(id3, { invoice_slug: l3.slug, transaction_nsu: l3.tnsu });
  n = checks();
  assert.equal(await app.pollRoutedPix(Date.now() + 25 * 3600_000), 0);
  assert.equal(checks(), n);
}
console.log('✔ Conferência periódica: só Pix reais da InfinitePay com dados do webhook e < 24 h');

// ---------- links de pagamento em Produção ----------
{
  r = await dono.post('/app/api/links', { name: 'Bolo', amount: 150 });
  assert.equal(r.status, 400); assert.match(r.body.error, /R\$ 2,00/);
  r = await dono.post('/app/api/links', { name: 'Bolo', amount: 2500, boleto: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /Boleto real/);
  r = await dono.post('/app/api/links', { name: 'Bolo de cenoura', amount: 2500 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const url = r.body.data.url as string;
  r = await dono.get('/app/api/links');
  assert.equal(r.body.data.length, 1); assert.equal(r.body.data[0].url, url);
  dono.live = false;
  assert.equal((await dono.get('/app/api/links')).body.data.length, 0, 'link real não aparece no teste');
  dono.live = true;
}
console.log('✔ Links de pagamento em Produção: só Pix, a partir de R$ 2,00, separados do teste');

// ---------- a casca do painel tem a troca ----------
{
  const js = (await dono.get('/app/app.js?v=1')).body as string;
  assert.ok(js.includes('X-MP-Mode') && js.includes('data-mode="live"') && js.includes('Verificar pagamento') && js.includes('Pix real a partir de R$ 2,00'));
  const html = (await dono.get('/app')).body as string;
  assert.ok(html.includes('id="mode-slot"'));
}
console.log('✔ Painel: troca Teste/Produção, Verificar pagamento e mínimo do Pix real na casca');
void outraId;
process.exit(0);
