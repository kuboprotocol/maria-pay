// Woovi contra uma Woovi falsa em memória: nenhuma chamada sai para a internet.
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';

// chave do "servidor da Woovi" nos testes: a pública entra por WOOVI_WEBHOOK_PUBLIC_KEY, a privada assina os webhooks
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey; // chave desconhecida
const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 }); // chave nova da Woovi (rotação)
const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

// o ambiente precisa estar pronto antes de carregar a config
for (const k of ['PIX_PROVIDER', 'BOLETO_PROVIDER', 'PSP_PROVIDER', 'DATABASE_URL', 'CORA_CLIENT_ID', 'CORA_CERT_BASE64', 'CORA_KEY_BASE64', 'INTER_CLIENT_ID', 'INTER_CLIENT_SECRET', 'INTER_CERT_BASE64', 'INTER_KEY_BASE64']) delete process.env[k];
Object.assign(process.env, {
  WOOVI_APP_ID: 'Q2xpZW50X0lkXzEyMzpDbGllbnRfU2VjcmV0XzQ1Ng==', WOOVI_ENV: 'sandbox',
  WOOVI_WEBHOOK_PUBLIC_KEY: Buffer.from(pubPem).toString('base64'),
  PSP_WEBHOOK_TOKEN: 'tok-woovi', PUBLIC_URL: 'http://localhost:4040',
});

const { serve } = await import('@hono/node-server');
const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { generateApiKey, generateWebhookSecret, hashKey, newId, rand } = await import('../src/ids.js');
const { buildStaticBrCode, isValidBrCode } = await import('../src/brcode.js');
const { addMonths, buildBarcode, isValidBarcode } = await import('../src/boleto.js');
const { todaySP } = await import('../src/validate.js');
const { WOOVI_BASE_URL, WOOVI_WEBHOOK_PUBLIC_KEYS, registerWooviWebhook, verifyWooviSignature, wooviClient } = await import('../src/providers/woovi.js');
const { MariaPay } = await import('../sdk/index.js');

// ---------- config: seleção do provedor só por variável ----------
assert.equal(config.pixProvider, 'woovi'); assert.equal(config.boletoProvider, 'woovi'); // só WOOVI_APP_ID: entra sozinha
assert.equal(config.woovi.env, 'sandbox');
assert.equal(WOOVI_BASE_URL.sandbox, 'https://api.woovi-sandbox.com');
assert.equal(WOOVI_BASE_URL.production, 'https://api.woovi.com');
{
  // trocar para o Inter depois: basta PSP_PROVIDER=inter, ou preencher as INTER_* com PSP_PROVIDER vazio
  const { execFileSync } = await import('node:child_process');
  const pick = (extra: Record<string, string>) => execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./src/config.ts').then(m => console.log(m.config.pixProvider + ',' + m.config.boletoProvider))"], { env: { ...process.env, PSP_PROVIDER: '', ...extra }, encoding: 'utf8' }).trim();
  const interVars = { INTER_CLIENT_ID: 'a', INTER_CLIENT_SECRET: 'b', INTER_CERT_BASE64: 'c', INTER_KEY_BASE64: 'd' };
  assert.equal(pick({}), 'woovi,woovi');
  assert.equal(pick({ PSP_PROVIDER: 'inter' }), 'inter,inter');
  assert.equal(pick(interVars), 'inter,inter');
  assert.equal(pick({ PSP_PROVIDER: 'woovi', ...interVars }), 'woovi,woovi');
}
console.log('✔ Woovi: WOOVI_APP_ID escolhe a Woovi; PSP_PROVIDER=inter (ou INTER_* com PSP_PROVIDER vazio) troca para o Inter sem mudar código');

// ---------- Woovi falsa ----------
type Req = { method: string; path: string; headers: Record<string, string>; body: any };
const reqs: Req[] = [];
const charges = new Map<string, any>();
const refunds: any[] = [];
const hooks: any[] = [];
let publishedKeys: string[] = [];
let keyFetches = 0;

const wooviFetch = (env: 'sandbox' | 'production') => async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const base = WOOVI_BASE_URL[env];
  assert.ok(url.startsWith(base), url);
  const full = url.slice(base.length);
  const [path, qs] = full.split('?');
  const q = new URLSearchParams(qs ?? '');
  const r = (status: number, body?: unknown) => ({ status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const bad = (error: string) => r(400, { error });
  if (path === '/api/v1/webhook/public-keys') { keyFetches++; return r(200, { public_keys: publishedKeys.map((key, i) => ({ key_identifier: String(i), is_current: i === publishedKeys.length - 1, key })) }); }
  const body = init.body ? JSON.parse(init.body) : undefined;
  reqs.push({ method: init.method, path: full, headers: init.headers, body });
  if (init.headers.Authorization !== 'Q2xpZW50X0lkXzEyMzpDbGllbnRfU2VjcmV0XzQ1Ng==') return r(401, { error: 'appID inválido' });

  if (path === '/api/v1/charge' && init.method === 'POST') {
    assert.equal(q.get('return_existing'), 'true');
    if (!body.correlationID) return bad('correlationID obrigatório');
    if (!Number.isInteger(body.value) || body.value < 1) return bad('valor inválido');
    if (charges.has(body.correlationID)) return r(200, { charge: charges.get(body.correlationID), brCode: charges.get(body.correlationID).brCode });
    const transactionID = rand(32);
    const brCode = buildStaticBrCode({ pixKey: '65822139000166', merchantName: 'VERTAL COMPANY', merchantCity: 'SAO PAULO', amountCents: body.value, txid: transactionID.slice(0, 25) });
    const ch: any = { correlationID: body.correlationID, value: body.value, status: 'ACTIVE', type: body.type ?? 'DYNAMIC', comment: body.comment, transactionID, identifier: transactionID, brCode, req: body,
      paymentMethods: { pix: { method: 'PIX_COB', status: 'ACTIVE', transactionID, brCode, value: body.value } } };
    if (body.type === 'BOLETO') {
      const c = body.customer;
      if (!c?.name || !c?.taxID) return bad('O nome e o CPF/CNPJ do cliente são obrigatórios');
      for (const k of ['street', 'number', 'zipcode', 'neighborhood', 'city', 'state']) if (!c.address?.[k]) return bad(`Endereço do cliente incompleto: ${k}`);
      if (!/^\d{4}-\d{2}-\d{2}T/.test(body.dueDate)) return bad('dueDate inválido');
      const barcode = buildBarcode('341', body.value, body.dueDate.slice(0, 10), String(charges.size + 1).padStart(25, '0'));
      ch.paymentMethods.boleto = { method: 'BOLETO', status: 'CREATED', boletoBarcode: barcode, boletoDigitable: '0'.repeat(47), value: body.value };
    } else if (body.expiresIn < 300) return bad('expiresIn mínimo é 5 minutos');
    charges.set(body.correlationID, ch);
    return r(200, { charge: ch, correlationID: body.correlationID, brCode });
  }
  let m = path.match(/^\/api\/v1\/charge\/([^/]+)$/);
  if (m) {
    const ch = charges.get(decodeURIComponent(m[1])); if (!ch) return bad('Cobrança não encontrada');
    if (init.method === 'GET') return r(200, { charge: ch });
    if (init.method === 'DELETE') { if (ch.status !== 'ACTIVE') return bad('Cobrança não pode ser excluída'); ch.status = 'CANCELED'; if (ch.paymentMethods.boleto) ch.paymentMethods.boleto.status = 'CANCELED'; return r(200, { status: 'OK', id: m[1] }); }
  }
  m = path.match(/^\/api\/v1\/charge\/([^/]+)\/refund$/);
  if (m && init.method === 'POST') {
    const ch = charges.get(decodeURIComponent(m[1])); if (!ch) return bad('Cobrança não encontrada');
    if (ch.status !== 'COMPLETED') return bad('Cobrança não está paga');
    if (body.value > ch.value) return bad('Valor maior que a cobrança');
    const ref = { status: 'IN_PROCESSING', value: body.value, correlationID: body.correlationID, endToEndId: `D54811417${rand(23)}`, comment: body.comment };
    refunds.push({ charge: ch.correlationID, ...ref }); return r(200, { refund: ref });
  }
  if (path === '/api/v1/transaction' && init.method === 'GET') {
    const ch = charges.get(q.get('charge') ?? '');
    return r(200, { transactions: ch?.e2e ? [{ endToEndId: ch.e2e, type: 'PAYMENT', value: ch.value, charge: { correlationID: ch.correlationID } }] : [] });
  }
  if (path === '/openpix/testing' && init.method === 'GET') {
    if (env !== 'sandbox') return r(404, { error: 'not found' });
    const ch = [...charges.values()].find(c => c.transactionID === q.get('transactionID')); if (!ch) return bad('transação não encontrada');
    pay(ch.correlationID); return r(200, { status: 'OK' });
  }
  if (path === '/api/v1/webhook') {
    if (init.method === 'GET') return r(200, { webhooks: hooks.filter(h => !q.get('url') || h.url === q.get('url')) });
    if (init.method === 'POST') { assert.match(body.webhook.url, /^https:\/\//); const w = { id: rand(10), ...body.webhook }; hooks.push(w); return r(200, { webhook: w }); }
  }
  return r(404, { error: 'not found' });
};
function pay(correlationID: string) {
  const ch = charges.get(correlationID)!;
  ch.status = 'COMPLETED'; ch.paidAt = new Date().toISOString(); ch.e2e = `E54811417${rand(23)}`;
  if (ch.paymentMethods.boleto) ch.paymentMethods.boleto.status = 'COMPLETED'; else ch.paymentMethods.pix.status = 'COMPLETED';
  return ch.e2e as string;
}
const sign = (raw: string, key = privateKey) => { const s = createSign('sha256'); s.update(raw); s.end(); return s.sign(key, 'base64'); };

// ---------- webhook do lojista ----------
const events: any[] = [];
const hook = createServer((req, res) => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => { events.push(JSON.parse(b)); res.end('ok'); }); }).listen(4041);
const waitFor = async (fn: () => boolean) => { for (let i = 0; i < 80 && !fn(); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(fn(), 'tempo esgotado'); };

const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja Woovi', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const liveKey = generateApiKey('live');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'live', hash: hashKey(liveKey), prefix: '' });
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, wooviClient: wooviClient({ fetch: wooviFetch('sandbox') }) });
const server = serve({ fetch: app.fetch, port: 4040 });
const B = 'http://localhost:4040';
const sp = new MariaPay(liveKey, { baseUrl: B });
await sp.webhooks.setUrl('http://localhost:4041/hook');
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${B}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
/** webhook da Woovi assinado (corpo cru exatamente como enviado) */
const wooviHook = (body: unknown, key = privateKey) => { const raw = JSON.stringify(body); return post('/psp/woovi/tok-woovi', raw, { 'x-webhook-signature': sign(raw, key) }); };
const completed = (correlationID: string, extra: object = {}) => ({ event: 'OPENPIX:CHARGE_COMPLETED', charge: { correlationID, status: 'COMPLETED', value: charges.get(correlationID)?.value }, company: { taxID: '65822139000166' }, ...extra });
const customer = { name: 'Ana Souza', email: 'ana@exemplo.com', taxId: '529.982.247-25', cellphone: '+55 11 98765-4321' };
const address = { zipCode: '04849-065', street: 'Rua Francisco Milano', number: '144', neighborhood: 'Jardim', city: 'São Paulo', state: 'sp' };

// ---------- assinatura ----------
assert.ok(verifyWooviSignature('{"a":1}', sign('{"a":1}'), [pubPem]));
assert.equal(verifyWooviSignature('{"a":2}', sign('{"a":1}'), [pubPem]), false); // corpo alterado
assert.equal(verifyWooviSignature('{"a":1}', '', [pubPem]), false);
assert.equal(WOOVI_WEBHOOK_PUBLIC_KEYS.production.length, 1); assert.equal(WOOVI_WEBHOOK_PUBLIC_KEYS.sandbox.length, 1);
console.log('✔ Woovi: x-webhook-signature (RSA-SHA256, base64) conferida sobre o corpo cru');

// ---------- Pix ----------
const pix = await sp.pix.create({ amount: 1000, description: 'Plano VERTAL', customer, expiresIn: 3600 });
assert.equal(pix.status, 'PENDING'); assert.equal(pix.fee, 99); assert.equal(pix.netAmount, 901); // taxa da Dona Maria Pay não muda
assert.ok(isValidBrCode(pix.brCode!));
const created = reqs.at(-1)!;
assert.deepEqual([created.method, created.path], ['POST', '/api/v1/charge?return_existing=true']);
const pixRow = (await store.getCharge(pix.id, merchantId))!;
assert.equal(pixRow.provider, 'woovi'); assert.equal(pixRow.txid.length, 32);
assert.deepEqual(created.body, { correlationID: pixRow.txid, value: 1000, expiresIn: 3600, comment: 'Plano VERTAL', customer: { name: 'Ana Souza', taxID: '52998224725', email: 'ana@exemplo.com' } });
const curto = await sp.pix.create({ amount: 500, expiresIn: 60 }); // sem cliente; a Woovi exige 5 min de expiração
assert.equal(reqs.at(-1)!.body.expiresIn, 300); assert.equal(reqs.at(-1)!.body.customer, undefined); assert.equal(curto.status, 'PENDING');
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING');

// webhook: token errado 403; sem assinatura ou assinatura de outra chave 401; aviso assinado sozinho não dá baixa
assert.equal((await post('/psp/woovi/errado', completed(pixRow.txid))).status, 403);
assert.equal((await post('/psp/woovi/tok-woovi', completed(pixRow.txid))).status, 401);
assert.equal((await wooviHook(completed(pixRow.txid), otherKey)).status, 401);
assert.equal((await post('/psp/woovi/tok-woovi', { evento: 'teste_webhook', data_criacao: new Date().toISOString() })).status, 200); // teste do cadastro
assert.equal((await wooviHook(completed(pixRow.txid, { pix: { endToEndId: 'Efalso' } }))).status, 200); await app.settlePsp();
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING'); // a Woovi ainda diz ACTIVE
const e2e = pay(pixRow.txid);
assert.equal((await wooviHook(completed(pixRow.txid, { pix: { endToEndId: e2e } }))).status, 200); await app.settlePsp();
const paidPix = await sp.pix.get(pix.id);
assert.equal(paidPix.status, 'PAID'); assert.equal(paidPix.endToEndId, e2e); // vem das transações da cobrança
await waitFor(() => events.some(e => e.event === 'charge.paid' && e.data.id === pix.id));
assert.equal(events.filter(e => e.event === 'charge.paid' && e.data.id === pix.id).length, 1);
assert.equal((await wooviHook(completed('desconhecido'))).status, 200); // fora da Dona Maria Pay: 200 para não repetir
assert.equal((await wooviHook({ event: 'OPENPIX:CHARGE_EXPIRED', charge: { correlationID: pixRow.txid } })).status, 200);
console.log('✔ Woovi Pix: POST /charge (centavos, correlationID), expiração mínima, webhook assinado + consulta, endToEndId guardado, charge.paid');

// rotação de chave: assinatura com a chave nova é aceita depois de buscar /api/v1/webhook/public-keys
const p5 = await sp.pix.create({ amount: 800, customer });
const p5Row = (await store.getCharge(p5.id, merchantId))!;
pay(p5Row.txid);
assert.equal((await wooviHook(completed(p5Row.txid), rotated.privateKey)).status, 401); // ainda não publicada
publishedKeys = [rotated.publicKey.export({ type: 'spki', format: 'pem' }).toString()];
keyFetches = 0;
// a lista buscada fica em cache por 1 h: um app novo busca de novo
const appR = createApp(store, { rateLimitPerSecond: 1_000_000, wooviClient: wooviClient({ fetch: wooviFetch('sandbox') }) });
const raw5 = JSON.stringify(completed(p5Row.txid));
assert.equal((await appR.request('/psp/woovi/tok-woovi', { method: 'POST', body: raw5, headers: { 'Content-Type': 'application/json', 'x-webhook-signature': sign(raw5, rotated.privateKey) } })).status, 200);
await appR.settlePsp();
assert.equal(keyFetches, 1);
assert.equal((await sp.pix.get(p5.id)).status, 'PAID');
console.log('✔ Woovi: troca de chave do webhook acompanhada pelo endpoint público de chaves');

// cancelamento: DELETE /charge/:correlationID
const p2 = await sp.pix.create({ amount: 700, customer });
const p2Row = (await store.getCharge(p2.id, merchantId))!;
assert.equal((await sp.pix.cancel(p2.id)).status, 'CANCELLED');
assert.deepEqual([reqs.at(-1)!.method, reqs.at(-1)!.path], ['DELETE', `/api/v1/charge/${p2Row.txid}`]);
assert.equal(charges.get(p2Row.txid).status, 'CANCELED');
// sandbox: simulate-payment com chave live usa /openpix/testing e confirma pela consulta
const p3 = await sp.pix.simulatePayment((await sp.pix.create({ amount: 900, customer })).id);
assert.equal(p3.status, 'PAID'); assert.match(p3.endToEndId!, /^E54811417/);
assert.ok(reqs.some(r => r.method === 'GET' && r.path.startsWith('/openpix/testing?transactionID=')));
// pago depois de expirar: o webhook ainda dá baixa
const p4 = await sp.pix.create({ amount: 600, customer, expiresIn: 60 });
const p4Row = (await store.getCharge(p4.id, merchantId))!;
await store.updateCharge(p4.id, { status: 'EXPIRED' });
pay(p4Row.txid);
await wooviHook(completed(p4Row.txid)); await app.settlePsp();
assert.equal((await sp.pix.get(p4.id)).status, 'PAID');
console.log('✔ Woovi: cancelamento, pagamento no sandbox (/openpix/testing), pagamento após expirar');

// ---------- boleto com Pix ----------
const due = addMonths(todaySP(), 1);
await assert.rejects(sp.boletos.create({ amount: 15000, dueDate: due, description: 'Sem endereço', customer }), /exige o endereço completo do pagador/);
const bol = await sp.boletos.create({ amount: 15000, dueDate: due, description: 'Mensalidade', customer: { ...customer, taxId: '65.822.139/0001-66', address }, finePercent: 2, interestMonthly: 1 });
const emit = reqs.filter(r => r.method === 'POST' && r.path.startsWith('/api/v1/charge?')).at(-1)!;
assert.equal(emit.body.type, 'BOLETO'); assert.equal(emit.body.value, 15000); assert.equal(emit.body.dueDate, `${due}T12:00:00.000Z`);
assert.equal(emit.body.daysAfterDueDate, 30);
assert.deepEqual(emit.body.fines, { value: 200 }); assert.deepEqual(emit.body.interests, { value: 3 }); // 2% de multa; 1% ao mês ≈ 0,03% ao dia
assert.deepEqual(emit.body.customer, { name: 'Ana Souza', taxID: '65822139000166', email: 'ana@exemplo.com', phone: '5511987654321', address: { zipcode: '04849065', street: 'Rua Francisco Milano', number: '144', neighborhood: 'Jardim', city: 'São Paulo', state: 'SP', country: 'BR' } });
assert.equal(bol.fee, 349);
assert.ok(isValidBrCode(bol.brCode!)); // Pix do boleto
assert.ok(isValidBarcode(bol.boleto!.barcode)); assert.match(bol.boleto!.digitableLine, /^\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}$/);
assert.equal(bol.boleto!.pdfUrl, `${B}/pay/${bol.id}`); // página da Dona Maria Pay com linha digitável e Pix
const corrBol = bol.boleto!.providerChargeId;
assert.equal((await wooviHook(completed(corrBol, { boleto: { status: 'COMPLETED' } }))).status, 200); await app.settlePsp();
assert.equal((await sp.boletos.get(bol.id)).status, 'PENDING'); // a Woovi ainda diz ACTIVE
pay(corrBol);
await wooviHook(completed(corrBol, { boleto: { status: 'COMPLETED', boletoBarcode: bol.boleto!.barcode } })); await app.settlePsp();
assert.equal((await sp.boletos.get(bol.id)).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'charge.paid' && e.data.id === bol.id));
const bol2 = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Teste', customer: { ...customer, address } });
assert.equal((await sp.boletos.simulatePayment(bol2.id)).status, 'PAID');
const bol3 = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Cancelar', customer: { ...customer, address } });
assert.equal((await sp.boletos.cancel(bol3.id)).status, 'CANCELLED');
assert.equal(charges.get(bol3.boleto!.providerChargeId).status, 'CANCELED');
const car = await sp.boletos.createCarne({ totalAmount: 30000, installments: 3, firstDueDate: due, description: 'Curso', customer: { ...customer, address } });
assert.equal(car.parcels.length, 3);
assert.deepEqual(car.parcels.map((p: any) => p.boleto!.dueDate), [due, addMonths(due, 1), addMonths(due, 2)]);
assert.equal(new Set(car.parcels.map((p: any) => p.boleto!.providerChargeId)).size, 3);
console.log('✔ Woovi boleto: type BOLETO com Pix, endereço obrigatório, multa/juros em basis points, webhook assinado + consulta, sandbox, cancelamento, carnê');

// ---------- v2: transparente, checkout hospedado, reembolso ----------
const sp2 = sp.v2;
const tx = await sp2.transparents.create({ method: 'PIX', data: { amount: 2500, customer } });
assert.ok(isValidBrCode(tx.brCode!));
assert.equal((await sp2.transparents.simulatePayment(tx.id)).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'transparent.completed' && JSON.stringify(e.data).includes(tx.id)));
const net0 = (await sp.balance()).net;
const ref = await sp2.transparents.refund(tx.id, 'Cliente desistiu');
assert.equal(ref.amount, 2500); assert.equal(ref.status, 'PROCESSING');
const txRow = (await store.getCharge(tx.id, merchantId))!;
assert.equal(txRow.status, 'REFUNDED'); assert.equal(txRow.refund!.feeReturned, false); assert.match(txRow.refund!.providerId!, /^D54811417/);
const dev = refunds.at(-1)!;
assert.equal(dev.charge, txRow.txid); assert.equal(dev.value, 2500); assert.equal(dev.comment, 'Cliente desistiu'); assert.equal(dev.correlationID, txRow.refund!.id);
assert.equal((await sp.balance()).net, net0 - 2500); // valor total sai do saldo, a taxa não volta
await waitFor(() => events.some(e => e.event === 'transparent.refunded'));
const again = await fetch(`${B}/v2/transparents/refund`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tx.id }) }).then(r => r.json());
assert.equal(again.error, 'Esta cobrança já foi reembolsada.');

const txBol = await sp2.transparents.create({ method: 'BOLETO', data: { amount: 4000, customer: { ...customer, address } } as any });
assert.ok(txBol.id);
const txBolErr = await fetch(`${B}/v2/transparents/create`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO', data: { amount: 4000, customer: { name: 'Bruno Lima', taxId: '11144477735', email: 'bruno@exemplo.com' } } }) }).then(r => r.json());
assert.match(txBolErr.error, /exige o endereço completo do pagador/);

const prod = await sp2.products.create({ externalId: 'curso', name: 'Curso', price: 4990 });
const ck = await sp2.checkouts.create({ items: [{ id: prod.id, quantity: 1 }] });
const start = await post(`/pay/${ck.id}/start`, { method: 'PIX', customer }).then(r => r.json());
assert.ok(start.data?.chargeId, JSON.stringify(start));
const ckRow = (await store.getCharge(start.data.chargeId, merchantId))!;
assert.equal(ckRow.provider, 'woovi');
pay(ckRow.txid);
await wooviHook(completed(ckRow.txid)); await app.settlePsp();
assert.equal((await sp2.checkouts.get({ id: ck.id })).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'checkout.completed'));
const ckRef = await sp2.checkouts.refund(ck.id, 'Arrependimento');
assert.equal(ckRef.amount, 4990);
await waitFor(() => events.some(e => e.event === 'checkout.refunded'));
console.log('✔ Woovi v2: transparente (sandbox), reembolso do valor total sem devolver a taxa, checkout hospedado pago pelo webhook e reembolsado');

// ---------- produção: sem simulação; cadastro do webhook ----------
const appProd = createApp(store, { rateLimitPerSecond: 1_000_000, wooviClient: wooviClient({ fetch: wooviFetch('production'), env: 'production' }) });
const serverProd = serve({ fetch: appProd.fetch, port: 4042 });
const spProd = new MariaPay(liveKey, { baseUrl: 'http://localhost:4042' });
const pp = await spProd.pix.create({ amount: 1000, customer });
await assert.rejects(spProd.pix.simulatePayment(pp.id), /Disponível apenas com chave sp_test_/);

const url = 'https://api.exemplo.com/psp/woovi/tok';
const w1 = await registerWooviWebhook(url, wooviClient({ fetch: wooviFetch('sandbox') }));
assert.deepEqual(w1.created, ['OPENPIX:CHARGE_COMPLETED']);
const w2 = await registerWooviWebhook(url, wooviClient({ fetch: wooviFetch('sandbox') })); // de novo: não duplica
assert.deepEqual(w2.created, []); assert.equal(hooks.length, 1);
assert.deepEqual(hooks[0], { id: hooks[0].id, name: 'Dona Maria Pay OPENPIX:CHARGE_COMPLETED', event: 'OPENPIX:CHARGE_COMPLETED', url, isActive: true });
// AppID errado: erro claro, sem vazar o AppID
await assert.rejects(wooviClient({ fetch: wooviFetch('sandbox'), appId: 'errado' }).call('GET', '/api/v1/charge/x'), (e: Error) => /401/.test(e.message) && !e.message.includes('errado'));
console.log('✔ Woovi produção: simulate-payment recusado; cadastro idempotente do webhook\n\n🎯 Testes da Woovi passaram');

server.close(); serverProd.close(); hook.close();
process.exit(0);
