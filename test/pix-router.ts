// Roteador Pix (InfinitePay + Woovi) contra provedores falsos em memória: nenhuma chamada sai para a internet.
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

// ambiente antes de carregar a config: caminho antigo = static; roteador montado à mão (com fetch falso)
for (const k of ['PIX_PROVIDER', 'BOLETO_PROVIDER', 'PSP_PROVIDER', 'DATABASE_URL', 'WOOVI_APP_ID', 'INTER_CLIENT_ID', 'CORA_CLIENT_ID', 'PIX_ROUTER_ENABLED', 'PIX_ROUTER_CREDENTIALS_KEY']) delete process.env[k];
Object.assign(process.env, {
  PIX_PROVIDER: 'static', PIX_KEY: '65822139000166', WOOVI_ENV: 'sandbox',
  WOOVI_WEBHOOK_PUBLIC_KEY: Buffer.from(pubPem).toString('base64'),
  PSP_WEBHOOK_TOKEN: 'tok-router', PUBLIC_URL: 'https://pay.exemplo.com.br', ADMIN_TOKEN: 'adm-router-123',
});

const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { generateApiKey, generateWebhookSecret, hashKey, newId, rand } = await import('../src/ids.js');
const { buildStaticBrCode } = await import('../src/brcode.js');
const { feeFor } = await import('../src/fees.js');
const { WOOVI_BASE_URL } = await import('../src/providers/woovi.js');
const { parseKey, seal, open } = await import('../src/pix-router/crypto.js');
const { createPixRouter, planRoute } = await import('../src/pix-router/router.js');
const { MemoryRouterStore } = await import('../src/pix-router/store.js');
const { INFINITEPAY_BASE_URL } = await import('../src/pix-router/infinitepay.js');

assert.equal(config.pixRouter.enabled, false, 'roteador desligado por padrão');
assert.deepEqual(config.pixRouter.merchantIds, []);

// ---------- cifragem das credenciais ----------
{
  const key = parseKey(randomBytes(32).toString('base64'));
  const s = seal({ handle: 'docesdamaria', apiKey: 'inchk_segredo123' }, key, 'mer_1', 'infinitepay');
  assert.ok(!s.includes('docesdamaria') && !s.includes('inchk_'), 'texto cifrado não mostra a credencial');
  assert.deepEqual(open(s, key, 'mer_1', 'infinitepay'), { handle: 'docesdamaria', apiKey: 'inchk_segredo123' });
  assert.throws(() => open(s, key, 'mer_2', 'infinitepay'), 'linha trocada de lojista não decifra (AAD)');
  assert.throws(() => open(s, parseKey(randomBytes(32).toString('hex')), 'mer_1', 'infinitepay'), 'outra chave não decifra');
  assert.throws(() => parseKey('curta'), /32 bytes/);
}
console.log('✔ Credenciais: AES-256-GCM, presas ao lojista + provedor, chave de 32 bytes');

// ---------- regras de escolha (sem rede) ----------
{
  const o = { defaultProvider: 'infinitepay' as const, failover: true };
  const both = new Set(['infinitepay', 'woovi'] as const);
  let p = planRoute({}, both, o); assert.ok(p?.ok); assert.deepEqual(p.order, ['infinitepay', 'woovi']);
  p = planRoute({ inAppQr: true }, both, o); assert.ok(p?.ok); assert.deepEqual(p.order, ['woovi']);
  p = planRoute({ inAppQr: true }, both, { ...o, allowHostedFallback: true }); assert.ok(p?.ok); assert.deepEqual(p.order, ['woovi', 'infinitepay']);
  p = planRoute({ split: true }, both, { ...o, allowHostedFallback: true }); assert.ok(p?.ok); assert.deepEqual(p.order, ['woovi'], 'split não tem plano B');
  p = planRoute({ pixAutomatico: true }, new Set(['infinitepay'] as const), o); assert.ok(p && !p.ok);
  p = planRoute({ inAppQr: true }, new Set(['infinitepay'] as const), { ...o, allowHostedFallback: true }); assert.ok(p?.ok); assert.deepEqual(p.order, ['infinitepay']);
  p = planRoute({}, new Set(['woovi'] as const), o); assert.ok(p?.ok); assert.deepEqual(p.order, ['woovi']);
  p = planRoute({}, both, { ...o, failover: false }); assert.ok(p?.ok); assert.deepEqual(p.order, ['infinitepay']);
  assert.equal(planRoute({}, new Set(), o), null, 'loja sem contas: caminho antigo');
  p = planRoute({ split: true }, new Set(), o); assert.ok(p && !p.ok);
}
console.log('✔ Regras: Pix comum → InfinitePay; QR no app/split/Pix Automático → Woovi; failover só quando o outro atende');

// ---------- InfinitePay falsa ----------
type IpReq = { path: string; headers: Record<string, string>; body: any };
const ipReqs: IpReq[] = [];
const ipLinks = new Map<string, { amount: number; paid: boolean; slug: string; tnsu: string; handle: string; paidAmount?: number; reportedAmount?: number }>();
let ipMode: 'ok' | 'down' | 'hang' | 'bad' = 'ok';
const ipFetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  assert.ok(url.startsWith(INFINITEPAY_BASE_URL), url);
  const path = url.slice(INFINITEPAY_BASE_URL.length);
  const body = init.body ? JSON.parse(init.body) : {};
  ipReqs.push({ path, headers: init.headers, body });
  const r = (status: number, b: unknown) => ({ status, text: async () => JSON.stringify(b) });
  if (path === '/links') {
    if (ipMode === 'down') return r(503, { message: 'indisponível' });
    if (ipMode === 'hang') return new Promise<never>(() => {});
    if (ipMode === 'bad') return r(400, { message: 'items inválidos' });
    if (init.headers['X-Api-Key'] && init.headers['X-Api-Key'] !== 'inchk_chave_da_loja_1') return r(403, { message: 'handle e chave de contas diferentes' });
    const slug = `inv${rand(8)}`;
    ipLinks.set(body.order_nsu, { amount: body.items[0].price, paid: false, slug, tnsu: '', handle: body.handle });
    return r(200, { url: `https://checkout.infinitepay.io/${body.handle}/${slug}`, slug });
  }
  if (path === '/payment_check') {
    const l = ipLinks.get(body.order_nsu);
    const match = !!l && l.handle === body.handle && l.slug === body.slug && l.tnsu === body.transaction_nsu;
    if (!match || !l!.paid) return r(200, { success: match, paid: false });
    return r(200, { success: true, paid: true, amount: l!.reportedAmount ?? l!.amount, paid_amount: l!.paidAmount ?? l!.amount, installments: 1, capture_method: 'pix' });
  }
  return r(404, { message: 'not found' });
};
const ipPay = (orderNsu: string, extra: Partial<{ paidAmount: number; reportedAmount: number }> = {}) => {
  const l = ipLinks.get(orderNsu)!;
  Object.assign(l, { paid: true, tnsu: `tx-${rand(12)}`, ...extra });
  return { invoice_slug: l.slug, amount: l.amount, paid_amount: l.paidAmount ?? l.amount, installments: 1, capture_method: 'pix', transaction_nsu: l.tnsu, order_nsu: orderNsu, receipt_url: 'https://comprovante.exemplo/1' };
};

// ---------- Woovi falsa (várias contas: cada AppID é uma conta) ----------
type WReq = { method: string; path: string; auth: string; body: any };
const wReqs: WReq[] = [];
const wCharges = new Map<string, any>();
let wooviMode: 'ok' | 'down' = 'ok';
const APP_LOJA = 'QXBwSWRfTG9qYV9Eb2Nlczpz';
const APP_PLATAFORMA = 'QXBwSWRfUGxhdGFmb3JtYTpz';
const wooviFetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const base = WOOVI_BASE_URL.sandbox;
  assert.ok(url.startsWith(base), url);
  const full = url.slice(base.length);
  const [path, qs] = full.split('?');
  const q = new URLSearchParams(qs ?? '');
  const body = init.body ? JSON.parse(init.body) : undefined;
  const r = (status: number, b?: unknown) => ({ status, text: async () => (b === undefined ? '' : JSON.stringify(b)) });
  if (path === '/api/v1/webhook/public-keys') return r(200, { public_keys: [] });
  wReqs.push({ method: init.method, path: full, auth: init.headers.Authorization, body });
  if (![APP_LOJA, APP_PLATAFORMA].includes(init.headers.Authorization)) return r(401, { error: 'appID inválido' });
  if (wooviMode === 'down') return r(500, { error: 'erro interno' });
  if (path === '/api/v1/charge' && init.method === 'POST') {
    if (body.splits?.some((s: any) => !s.pixKey || !(s.value > 0))) return r(400, { error: 'split inválido' });
    const brCode = buildStaticBrCode({ pixKey: '12345678000199', merchantName: 'DOCES DA MARIA', merchantCity: 'SAO PAULO', amountCents: body.value, txid: body.correlationID.slice(0, 25) });
    const ch = { correlationID: body.correlationID, value: body.value, status: 'ACTIVE', brCode, splits: body.splits, account: init.headers.Authorization, paymentLinkUrl: `https://woovi-sandbox.com/pay/${body.correlationID}` };
    wCharges.set(body.correlationID, ch);
    return r(200, { charge: ch, brCode, correlationID: body.correlationID });
  }
  let m = path.match(/^\/api\/v1\/charge\/([^/]+)$/);
  if (m) {
    const ch = wCharges.get(decodeURIComponent(m[1]));
    if (!ch || ch.account !== init.headers.Authorization) return r(400, { error: 'Cobrança não encontrada' }); // outra conta não enxerga
    if (init.method === 'GET') return r(200, { charge: ch });
    if (init.method === 'DELETE') { ch.status = 'CANCELED'; return r(200, { status: 'OK' }); }
  }
  if (path === '/api/v1/transaction') { const ch = wCharges.get(q.get('charge') ?? ''); return r(200, { transactions: ch?.e2e ? [{ endToEndId: ch.e2e, type: 'PAYMENT' }] : [] }); }
  if (path === '/api/v1/subscriptions' && init.method === 'POST') {
    if (body.type !== 'PIX_RECURRING' || !body.customer?.address?.zipcode || !body.customer?.taxID) return r(400, { error: 'assinatura inválida' });
    return r(200, { subscription: { value: body.value, status: 'ACTIVE', correlationID: body.correlationID, paymentLinkUrl: 'https://woovi-sandbox.com/pay/sub1', pixRecurring: { recurrencyId: 'RN123', emv: '00020101pixautomatico', journey: body.pixRecurringOptions.journey, status: 'CREATED' } } });
  }
  if (path === '/api/v1/subaccount' && init.method === 'POST') return r(200, { subAccount: { name: body.name, pixKey: body.pixKey } });
  if (path === '/api/v1/webhook') return init.method === 'GET' ? r(200, { webhooks: [] }) : r(200, { webhook: body.webhook });
  return r(404, { error: 'not found' });
};
const wooviPay = (corr: string) => { const ch = wCharges.get(corr)!; ch.status = 'COMPLETED'; ch.e2e = `E${rand(31)}`; return ch.e2e as string; };
const sign = (raw: string) => { const s = createSign('sha256'); s.update(raw); s.end(); return s.sign(privateKey, 'base64'); };

// ---------- lojas ----------
const store = new MemoryStore();
const mkMerchant = async (name: string) => {
  const id = newId('mer');
  await store.createMerchant({ id, name, webhookUrl: null, webhookSecret: generateWebhookSecret() });
  const live = generateApiKey('live'); const test = generateApiKey('test');
  await store.createApiKey({ id: newId('key'), merchantId: id, mode: 'live', hash: hashKey(live), prefix: '' });
  await store.createApiKey({ id: newId('key'), merchantId: id, mode: 'test', hash: hashKey(test), prefix: '' });
  return { id, live, test };
};
const doces = await mkMerchant('Doces da Maria');      // InfinitePay + Woovi (conta própria)
const bolos = await mkMerchant('Bolos da Lourdes');    // só Woovi em subconta da plataforma
const fora = await mkMerchant('Loja fora da lista');   // não liberada
const semConta = await mkMerchant('Loja sem contas');  // liberada, sem contas

const routerStore = new MemoryRouterStore();
const mkRouter = (timeoutMs = 300) => createPixRouter(routerStore, {
  merchantIds: [doces.id, bolos.id, semConta.id], credentialsKey: parseKey(Buffer.alloc(32, 7).toString('base64')), timeoutMs, failover: true, defaultProvider: 'infinitepay',
  woovi: { env: 'sandbox', platformAppId: APP_PLATAFORMA, fetch: wooviFetch }, infinitepay: { fetch: ipFetch },
});
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, pixRouter: mkRouter() });
const appOff = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, pixRouter: null });

const json = (_b: unknown) => ({ 'Content-Type': 'application/json' });
const call = (a: typeof app, method: string, path: string, key?: string, body?: unknown, headers: Record<string, string> = {}) =>
  a.request(path, { method, headers: { ...json(body), ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const adm = (method: string, path: string, body?: unknown) => call(app, method, path, 'adm-router-123', body);

// ---------- flag desligada: nada muda ----------
{
  const r = await call(appOff, 'POST', '/v1/pix/charges', doces.live, { amount: 1500, description: 'Bolo', routing: { split: [{ pixKey: 'x', amount: 1 }], qualquer: 1 } });
  assert.equal(r.status, 201, 'routing é ignorado com o roteador desligado (como antes)');
  const d = (await r.json() as any).data;
  assert.ok(d.brCode, 'static gera BR Code'); assert.equal(d.routing, undefined);
  assert.equal((await call(appOff, 'GET', '/admin/pix-router/merchants/x/accounts', 'adm-router-123')).status, 404);
  assert.equal((await call(appOff, 'POST', '/psp/infinitepay/tok-router', undefined, {})).status, 404);
  assert.equal((await call(appOff, 'POST', '/v1/pix/automatico', doces.live, {})).status, 404);
  assert.equal(ipReqs.length + wReqs.length, 0, 'nenhum provedor novo chamado');
}
console.log('✔ Flag desligada: v1 igual ao de antes, rotas novas não existem, nenhum provedor novo chamado');

// ---------- admin: contas por lojista, cifradas ----------
{
  assert.equal((await call(app, 'PUT', `/admin/pix-router/merchants/${doces.id}/accounts/infinitepay`, 'errado', {})).status, 403);
  let r = await adm('PUT', `/admin/pix-router/merchants/${doces.id}/accounts/infinitepay`, { credentials: { handle: '$docesdamaria', apiKey: 'nao-e-chave' } });
  assert.equal(r.status, 400);
  r = await adm('PUT', `/admin/pix-router/merchants/${doces.id}/accounts/infinitepay`, { credentials: { handle: '$docesdamaria', apiKey: 'inchk_chave_da_loja_1' } });
  assert.equal(r.status, 200);
  const saved = (await r.json() as any).data;
  assert.equal(saved.label, '$doc*** + api key'); assert.ok(!JSON.stringify(saved).includes('inchk_'));
  r = await adm('PUT', `/admin/pix-router/merchants/${doces.id}/accounts/woovi`, { credentials: { appId: APP_LOJA }, registerWebhook: true });
  assert.equal((await r.json() as any).data.webhook, 'registered');
  assert.ok(wReqs.some(w => w.method === 'POST' && w.path === '/api/v1/webhook' && w.auth === APP_LOJA && w.body.webhook.url === 'https://pay.exemplo.com.br/psp/woovi/tok-router'), 'webhook cadastrado na conta Woovi da loja');
  r = await adm('PUT', `/admin/pix-router/merchants/${bolos.id}/accounts/woovi`, { credentials: { subaccountPixKey: 'lourdes@exemplo.com.br' }, createSubaccount: true });
  assert.equal((await r.json() as any).data.subaccount, 'created');
  assert.ok(wReqs.some(w => w.path === '/api/v1/subaccount' && w.auth === APP_PLATAFORMA && w.body.pixKey === 'lourdes@exemplo.com.br'));
  const list = (await (await adm('GET', `/admin/pix-router/merchants/${doces.id}/accounts`)).json() as any).data;
  assert.deepEqual(list.map((a: any) => a.provider).sort(), ['infinitepay', 'woovi']);
  const raw = JSON.stringify([...routerStore.accounts.values()]);
  assert.ok(!raw.includes('docesdamaria') && !raw.includes('inchk_chave') && !raw.includes(APP_LOJA), 'banco só guarda texto cifrado');
  const plan = (await (await adm('GET', `/admin/pix-router/merchants/${doces.id}/plan?split=1`)).json() as any).data.plan;
  assert.deepEqual(plan.order, ['woovi']);
}
console.log('✔ Admin: contas por lojista (InfiniteTag/API key, AppID, subconta) cifradas, nunca devolvidas; webhook/subconta na Woovi');

// ---------- Pix comum → InfinitePay ----------
let ipCharge: any;
{
  const r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 2590, description: 'Bolo de pote', customer: { name: 'Ana', email: 'ana@exemplo.com', cellphone: '11988887777' } });
  assert.equal(r.status, 201);
  ipCharge = (await r.json() as any).data;
  assert.equal(ipCharge.routing.provider, 'infinitepay'); assert.match(ipCharge.routing.reason, /InfinitePay/);
  assert.equal(ipCharge.brCode, null, 'InfinitePay não devolve QR');
  assert.match(ipCharge.paymentUrl, /^https:\/\/checkout\.infinitepay\.io\/docesdamaria\//);
  const link = ipReqs.find(x => x.path === '/links')!;
  assert.equal(link.body.handle, 'docesdamaria'); assert.equal(link.headers['X-Api-Key'], 'inchk_chave_da_loja_1');
  assert.deepEqual(link.body.items, [{ quantity: 1, price: 2590, description: 'Bolo de pote' }]);
  assert.equal(link.body.webhook.url, 'https://pay.exemplo.com.br/psp/infinitepay/tok-router');
  assert.equal(link.body.redirect_url, `https://pay.exemplo.com.br/pay/${ipCharge.id}/retorno`);
  assert.equal(link.body.options.single_payment, true); assert.match(link.body.options.valid_until, /-03:00$/);
  assert.deepEqual(link.body.customer, { name: 'Ana', email: 'ana@exemplo.com', phone_number: '+5511988887777' });
  const page = await app.request(`/pay/${ipCharge.id}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /parceiro InfinitePay/); assert.match(html, /PAGAR COM PIX/);
  assert.ok(html.includes(`href="${ipCharge.paymentUrl.replace(/&/g, '&amp;')}"`));
}
console.log('✔ Pix comum → InfinitePay: link hospedado com handle, order_nsu, webhook, redirect e options (com API key); /pay mostra a página parceira com o botão');

// ---------- baixa só com payment_check ----------
{
  const row = (await store.getChargePublic(ipCharge.id))!;
  const orderNsu = row.txid;
  // retorno com parâmetros inventados: não dá baixa
  let r = await app.request(`/pay/${ipCharge.id}/retorno?order_nsu=${orderNsu}&slug=falso&transaction_nsu=falso&capture_method=pix`);
  assert.equal(r.status, 302);
  assert.equal((await store.getChargePublic(ipCharge.id))!.status, 'PENDING', 'parâmetros da redirect_url sozinhos não dão baixa');
  // webhook sem token certo
  assert.equal((await call(app, 'POST', '/psp/infinitepay/errado', undefined, { order_nsu: orderNsu })).status, 403);
  // webhook "pago" forjado (a InfinitePay diz que não): não dá baixa
  r = await call(app, 'POST', '/psp/infinitepay/tok-router', undefined, { invoice_slug: 'x', transaction_nsu: 'y', order_nsu: orderNsu, amount: 2590, paid_amount: 2590, capture_method: 'pix' });
  assert.equal(r.status, 200); await app.settlePsp();
  assert.equal((await store.getChargePublic(ipCharge.id))!.status, 'PENDING', 'webhook sem assinatura não basta');
  // pago de verdade, mas a InfinitePay informa outro valor original: não dá baixa
  const evMismatch = ipPay(orderNsu, { reportedAmount: 100 });
  await call(app, 'POST', '/psp/infinitepay/tok-router', undefined, evMismatch); await app.settlePsp();
  assert.equal((await store.getChargePublic(ipCharge.id))!.status, 'PENDING', 'valor diferente não dá baixa');
  // pago de verdade (paid_amount maior por juros de parcelamento repassados é aceito)
  const ev = ipPay(orderNsu, { paidAmount: 2700, reportedAmount: 2590 });
  r = await call(app, 'POST', '/psp/infinitepay/tok-router', undefined, ev);
  assert.equal(r.status, 200); await app.settlePsp();
  const paid = (await store.getChargePublic(ipCharge.id))!;
  assert.equal(paid.status, 'PAID');
  const check = ipReqs.filter(x => x.path === '/payment_check').at(-1)!;
  assert.deepEqual(check.body, { handle: 'docesdamaria', order_nsu: orderNsu, transaction_nsu: ev.transaction_nsu, slug: ev.invoice_slug });
  const route = (await routerStore.getRoute(ipCharge.id))!;
  assert.equal(route.providerData?.capture_method, 'pix'); assert.equal(route.providerData?.paid_amount, 2700);
  const page = await app.request(`/pay/${ipCharge.id}`);
  assert.equal(page.status, 200, 'pago: mostra a nossa página, não redireciona');
}
console.log('✔ InfinitePay: baixa só depois do payment_check (redirect e webhook sozinhos não bastam; valor original conferido)');

// ---------- retorno do comprador com dados reais confirma pelo payment_check ----------
{
  const r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1000, description: 'Brigadeiro' });
  const d = (await r.json() as any).data;
  const row = (await store.getChargePublic(d.id))!;
  const ev = ipPay(row.txid);
  const back = await app.request(`/pay/${d.id}/retorno?order_nsu=${row.txid}&slug=${ev.invoice_slug}&transaction_nsu=${ev.transaction_nsu}`);
  assert.equal(back.status, 302); assert.equal(back.headers.get('location'), `/pay/${d.id}`);
  assert.equal((await store.getChargePublic(d.id))!.status, 'PAID');
}
console.log('✔ InfinitePay: volta do comprador usa slug/transaction_nsu só para chamar o payment_check');

// ---------- QR dentro do app / split → Woovi (conta da loja) ----------
let wCharge: any;
{
  let r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 4200, description: 'Torta', routing: { inAppQr: true } });
  assert.equal(r.status, 201);
  wCharge = (await r.json() as any).data;
  assert.equal(wCharge.routing.provider, 'woovi'); assert.ok(wCharge.brCode && wCharge.brCodeBase64, 'QR volta para o app');
  const req = wReqs.filter(w => w.path.startsWith('/api/v1/charge?')).at(-1)!;
  assert.equal(req.auth, APP_LOJA, 'AppID da própria loja'); assert.equal(req.body.splits, undefined);
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 5000, routing: { split: [{ pixKey: 'parceiro@exemplo.com', amount: 500, type: 'SPLIT_PARTNER' }] } });
  assert.equal(r.status, 201); assert.equal((await r.json() as any).data.routing.provider, 'woovi');
  assert.deepEqual(wReqs.filter(w => w.path.startsWith('/api/v1/charge?')).at(-1)!.body.splits, [{ pixKey: 'parceiro@exemplo.com', value: 500, splitType: 'SPLIT_PARTNER' }]);
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 5000, routing: { split: [{ pixKey: '', amount: 1 }] } });
  assert.equal(r.status, 400, 'routing inválido com o roteador ligado = 400');
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1000, routing: { split: [{ pixKey: 'a@b.com', amount: 2000 }] } });
  assert.equal(r.status, 400, 'split maior que a cobrança');
}
console.log('✔ QR no app e split → Woovi com o AppID da loja; split validado');

// ---------- webhook Woovi (assinado) de cobrança do roteador confere na conta da loja ----------
{
  const row = (await store.getChargePublic(wCharge.id))!;
  const e2e = wooviPay(row.txid);
  const raw = JSON.stringify({ event: 'OPENPIX:CHARGE_COMPLETED', charge: { correlationID: row.txid, status: 'COMPLETED', value: 4200 }, pix: { endToEndId: e2e } });
  assert.equal((await app.request('/psp/woovi/tok-router', { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'x-webhook-signature': 'assinatura-falsa' } })).status, 401);
  assert.equal((await app.request('/psp/woovi/tok-router', { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'x-webhook-signature': sign(raw) } })).status, 200);
  await app.settlePsp();
  const paid = (await store.getChargePublic(wCharge.id))!;
  assert.equal(paid.status, 'PAID'); assert.equal(paid.endToEndId, e2e);
  assert.ok(wReqs.some(w => w.method === 'GET' && w.path === `/api/v1/charge/${row.txid}` && w.auth === APP_LOJA), 'consulta com o AppID da loja, não o da plataforma');
}
console.log('✔ Woovi: webhook assinado + consulta na conta da própria loja antes da baixa');

// ---------- failover ----------
{
  ipMode = 'down';
  let r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1990 });
  assert.equal(r.status, 201);
  let d = (await r.json() as any).data;
  assert.equal(d.routing.provider, 'woovi'); assert.equal(d.routing.failover, true); assert.match(d.routing.reason, /failover para woovi/);
  const route = (await routerStore.getRoute(d.id))!;
  assert.deepEqual(route.attempts.map(a => [a.provider, a.ok]), [['infinitepay', false], ['woovi', true]]);
  ipMode = 'hang';
  const t0 = Date.now();
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1990 });
  d = (await r.json() as any).data;
  assert.equal(d.routing.provider, 'woovi', 'timeout da InfinitePay → Woovi'); assert.ok(Date.now() - t0 < 2000);
  ipMode = 'bad';
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1990 });
  assert.equal(r.status, 400, '400 da InfinitePay = dado ruim, não troca de provedor');
  ipMode = 'ok'; wooviMode = 'down';
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1990, routing: { split: [{ pixKey: 'a@b.com', amount: 100 }] } });
  assert.equal(r.status, 502, 'split sem Woovi: sem plano B');
  const before = ipReqs.length;
  r = await call(app, 'POST', '/v1/pix/charges', doces.live, { amount: 1990, routing: { inAppQr: true, allowHostedFallback: true } });
  assert.equal(r.status, 201); assert.equal((await r.json() as any).data.routing.provider, 'infinitepay', 'QR no app aceita link hospedado se pedido');
  assert.equal(ipReqs.length, before + 1);
  wooviMode = 'ok';
}
console.log('✔ Failover: InfinitePay fora/lenta → Woovi; 400 não troca; split sem plano B; QR no app → link só com allowHostedFallback');

// ---------- subconta Woovi na conta da plataforma ----------
{
  const r = await call(app, 'POST', '/v1/pix/charges', bolos.live, { amount: 3000, description: 'Bolo' });
  assert.equal(r.status, 201);
  const d = (await r.json() as any).data;
  assert.equal(d.routing.provider, 'woovi'); assert.match(d.routing.reason, /sem conta InfinitePay/);
  const req = wReqs.filter(w => w.path.startsWith('/api/v1/charge?')).at(-1)!;
  assert.equal(req.auth, APP_PLATAFORMA);
  assert.deepEqual(req.body.splits, [{ pixKey: 'lourdes@exemplo.com.br', value: 3000 - feeFor('pix'), splitType: 'SPLIT_SUB_ACCOUNT' }], 'loja recebe o valor menos a taxa');
  // cancelar cobrança do roteador cancela na conta certa
  const c = await call(app, 'POST', `/v1/pix/charges/${d.id}/cancel`, bolos.live);
  assert.equal(c.status, 200);
  assert.ok(wReqs.some(w => w.method === 'DELETE' && w.auth === APP_PLATAFORMA));
}
console.log('✔ Subconta: AppID da plataforma + split para a subconta da loja (taxa fica na plataforma); cancelar vai à conta certa');

// ---------- quem fica no caminho antigo ----------
{
  for (const m of [fora, semConta]) {
    const r = await call(app, 'POST', '/v1/pix/charges', m.live, { amount: 1500 });
    assert.equal(r.status, 201);
    const d = (await r.json() as any).data;
    assert.equal(d.routing, undefined); assert.ok(d.brCode, 'static como antes');
  }
  let r = await call(app, 'POST', '/v1/pix/charges', semConta.live, { amount: 1500, routing: { split: [{ pixKey: 'a@b.com', amount: 100 }] } });
  assert.equal(r.status, 400, 'pediu split numa loja sem Woovi: recusa clara');
  r = await call(app, 'POST', '/v1/pix/charges', doces.test, { amount: 1500 });
  assert.equal((await r.json() as any).data.routing, undefined, 'chave sp_test_ segue simulada');
}
console.log('✔ Fora da lista, sem contas ou com sp_test_: caminho antigo, sem mudança');

// ---------- v2 transparente → Woovi (QR na resposta), com split ----------
{
  const r = await call(app, 'POST', '/v2/transparents/create', doces.live, { method: 'PIX', data: { amount: 2000, description: 'Pudim', splits: [{ subAccountId: 'sub@exemplo.com', amount: 300 }] } });
  assert.equal(r.status, 200, await r.clone().text());
  const d = (await r.json() as any).data;
  assert.ok(d.brCode);
  assert.deepEqual(wReqs.filter(w => w.path.startsWith('/api/v1/charge?')).at(-1)!.body.splits, [{ pixKey: 'sub@exemplo.com', value: 300, splitType: 'SPLIT_SUB_ACCOUNT' }]);
  const off = await call(appOff, 'POST', '/v2/transparents/create', doces.live, { method: 'PIX', data: { amount: 2000, splits: [{ subAccountId: 'sub@exemplo.com', amount: 300 }] } });
  assert.equal(off.status, 400, 'roteador desligado: split segue recusado como antes');
}
console.log('✔ v2 transparente: QR via Woovi da loja; splits liberados só com o roteador');

// ---------- Pix Automático ----------
{
  const body = { amount: 4990, frequency: 'MONTHLY', contract: 'Assinatura bolo do mes', customer: { name: 'Carla', taxId: '52998224725', address: { zipCode: '04849-065', street: 'Rua A', number: '10', neighborhood: 'Centro', city: 'Sao Paulo', state: 'sp' } } };
  let r = await call(app, 'POST', '/v1/pix/automatico', doces.live, body);
  assert.equal(r.status, 201);
  const d = (await r.json() as any).data;
  assert.equal(d.emv, '00020101pixautomatico'); assert.equal(d.status, 'CREATED');
  const req = wReqs.filter(w => w.path === '/api/v1/subscriptions').at(-1)!;
  assert.equal(req.auth, APP_LOJA); assert.equal(req.body.type, 'PIX_RECURRING'); assert.equal(req.body.pixRecurringOptions.journey, 'PAYMENT_ON_APPROVAL');
  assert.equal(req.body.customer.address.zipcode, '04849065'); assert.equal(req.body.customer.address.state, 'SP');
  r = await call(app, 'POST', '/v1/pix/automatico', semConta.live, body);
  assert.equal(r.status, 400);
  r = await call(app, 'POST', '/v1/pix/automatico', doces.test, body);
  assert.equal(r.status, 400);
}
console.log('✔ Pix Automático: só Woovi (jornada 3), só sp_live_, recusado sem conta Woovi');

console.log('\n🎯 Roteador Pix ok');
