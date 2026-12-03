// Cora (Integração Direta) contra uma Cora falsa em memória: nenhuma chamada sai para a internet.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// o ambiente precisa estar pronto antes de carregar a config
for (const k of ['PIX_PROVIDER', 'BOLETO_PROVIDER', 'PSP_PROVIDER', 'DATABASE_URL']) delete process.env[k];
const FAKE_CERT = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n';
Object.assign(process.env, {
  CORA_CLIENT_ID: 'int-teste', CORA_CERT_BASE64: Buffer.from(FAKE_CERT).toString('base64'),
  CORA_KEY_BASE64: Buffer.from('-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----\n').toString('base64'),
  CORA_ENV: 'stage', PSP_WEBHOOK_TOKEN: 'tok-cora', PUBLIC_URL: 'http://localhost:4020',
});

const { serve } = await import('@hono/node-server');
const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { generateApiKey, generateWebhookSecret, hashKey, newId } = await import('../src/ids.js');
const { buildStaticBrCode, isValidBrCode } = await import('../src/brcode.js');
const { addMonths, buildBarcode, isValidBarcode } = await import('../src/boleto.js');
const { todaySP } = await import('../src/validate.js');
const { CORA_BASE_URL, coraClient, dateInSP, decodePem, registerCoraWebhook, stableUuid } = await import('../src/providers/cora.js');
const { MariaPay } = await import('../sdk/index.js');

// ---------- config e utilitários ----------
assert.equal(config.pixProvider, 'cora'); assert.equal(config.boletoProvider, 'cora'); // credenciais da Cora no ambiente = Cora
assert.equal(config.cora.env, 'stage');
assert.equal(CORA_BASE_URL.stage, 'https://matls-clients.api.stage.cora.com.br');
assert.equal(CORA_BASE_URL.production, 'https://matls-clients.api.cora.com.br');
assert.equal(decodePem(process.env.CORA_CERT_BASE64!), FAKE_CERT);
assert.equal(decodePem('-----BEGIN CERTIFICATE-----\\nAB\\n-----END CERTIFICATE-----'), '-----BEGIN CERTIFICATE-----\nAB\n-----END CERTIFICATE-----');
assert.match(stableUuid('x'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
assert.equal(stableUuid('x'), stableUuid('x'));
assert.equal(dateInSP(0), todaySP());
console.log('✔ Cora: seleção pelo ambiente, URLs, PEM em base64');

// ---------- Cora falsa ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Req = { method: string; path: string; headers: Record<string, string>; body: any };
const reqs: Req[] = [];
const invoices = new Map<string, any>();
const endpoints: any[] = [];
let tokens = 0; let seq = 0; let fail401 = 0;
const coraFetch = (env: 'stage' | 'production') => async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const base = CORA_BASE_URL[env];
  assert.ok(url.startsWith(base), url);
  const path = url.slice(base.length);
  const r = (status: number, body?: unknown) => ({ status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  if (path === '/token') {
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(init.body, 'grant_type=client_credentials&client_id=int-teste');
    tokens++;
    return r(200, { access_token: `tok${tokens}`, expires_in: 86400, token_type: 'Bearer' });
  }
  const body = init.body ? JSON.parse(init.body) : undefined;
  reqs.push({ method: init.method, path, headers: init.headers, body });
  if (fail401 > 0) { fail401--; return r(401, { error: 'access_denied' }); }
  assert.match(init.headers.Authorization, /^Bearer tok\d+$/);
  if (init.method === 'POST') assert.match(init.headers['Idempotency-Key'], UUID);

  if (init.method === 'POST' && path === '/v2/invoices') {
    const amount = body.services[0].amount;
    if (amount < 500) return r(400, { code: 'invalid_request', message: 'Request has invalid parameters', errors: [{ code: 'services.amount', message: 'must be at least 500' }] });
    if (body.payment_terms.due_date < todaySP()) return r(400, { code: 'invalid_request', message: 'Request has invalid parameters', errors: [{ code: 'paymentTerms.dueDate', message: 'cannot be a past date' }] });
    const id = `inv_${++seq}x${Math.random().toString(36).slice(2, 10)}`;
    const pix = body.payment_forms.includes('PIX');
    const slip = body.payment_forms.includes('BANK_SLIP');
    const barcode = slip ? buildBarcode('403', amount, body.payment_terms.due_date, String(seq).padStart(25, '0')) : null;
    const inv = {
      id, status: 'OPEN', created_at: new Date().toISOString(), total_amount: amount, total_paid: 0, code: body.code,
      customer: body.customer, services: body.services, payment_terms: body.payment_terms,
      payment_options: { bank_slip: { barcode, digitable: barcode ? 'linha' : null, registered: slip, url: `https://storage.example/${id}.${slip ? 'pdf' : 'png'}` } },
      payments: [], pix: pix ? { emv: buildStaticBrCode({ pixKey: '65822139000166', merchantName: 'VERTAL COMPANY', merchantCity: 'SAO PAULO', amountCents: amount, txid: id.replace(/[^A-Za-z0-9]/g, '').slice(0, 25) }) } : null,
    };
    invoices.set(id, inv);
    return r(200, inv);
  }
  const m = path.match(/^\/v2\/invoices\/(inv_\w+)$/);
  if (m && init.method === 'GET') return invoices.has(m[1]) ? r(200, invoices.get(m[1])) : r(404);
  if (m && init.method === 'DELETE') {
    const inv = invoices.get(m[1]); if (!inv) return r(404);
    if (['PAID', 'IN_PAYMENT'].includes(inv.status)) return r(422, { code: 'PAY-0005', message: "The payment can't be cancelled" });
    inv.status = 'CANCELLED'; return r(204);
  }
  if (init.method === 'POST' && path === '/v2/invoices/pay') {
    if (env !== 'stage') return r(404);
    const inv = invoices.get(body.id); if (!inv) return r(404);
    inv.status = 'PAID'; inv.total_paid = inv.total_amount; inv.payments = [{ id: `pay_${seq}`, status: 'PAID', method: inv.pix && !inv.payment_options.bank_slip.registered ? 'PIX' : 'BANK_SLIP', total_paid: inv.total_amount }];
    return r(200, inv);
  }
  if (path === '/endpoints/' && init.method === 'POST') {
    const found = endpoints.find(e => e.key === init.headers['Idempotency-Key']);
    if (found) return r(200, found.ep);
    const ep = { id: `end_${endpoints.length + 1}`, url: body.url, resource: body.resource, trigger: body.trigger, active: true };
    endpoints.push({ key: init.headers['Idempotency-Key'], ep }); return r(200, ep);
  }
  return r(404);
};
const payInvoice = (id: string) => { const inv = invoices.get(id)!; inv.status = 'PAID'; inv.total_paid = inv.total_amount; };

// ---------- webhook do lojista ----------
const events: any[] = [];
const hook = createServer((req, res) => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => { events.push(JSON.parse(b)); res.end('ok'); }); }).listen(4021);
const waitFor = async (fn: () => boolean) => { for (let i = 0; i < 60 && !fn(); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(fn(), 'tempo esgotado'); };

const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja Cora', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const liveKey = generateApiKey('live');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'live', hash: hashKey(liveKey), prefix: '' });
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, coraClient: coraClient({ fetch: coraFetch('stage') }) });
const server = serve({ fetch: app.fetch, port: 4020 });
const B = 'http://localhost:4020';
const sp = new MariaPay(liveKey, { baseUrl: B });
await sp.webhooks.setUrl('http://localhost:4021/hook');
const coraHook = (resourceId: string, type = 'invoice.PAID', token = 'tok-cora', eventId = `evt_${Math.random().toString(36).slice(2)}`) =>
  fetch(`${B}/psp/cora/${token}`, { method: 'POST', headers: { 'user-agent': 'Cora-Webhook', 'webhook-event-id': eventId, 'webhook-event-type': type, 'webhook-resource-id': resourceId, 'content-length': '0' } });
const customer = { name: 'Ana Souza', email: 'ana@exemplo.com', taxId: '529.982.247-25' };

// ---------- Pix ----------
await assert.rejects(sp.pix.create({ amount: 1000 }), /exige nome e CPF\/CNPJ do pagador/);
await assert.rejects(sp.pix.create({ amount: 300, customer }), /valor mínimo do Pix é R\$ 5,00/);
assert.equal(reqs.length, 0); // validado antes de chamar a Cora
const pix = await sp.pix.create({ amount: 1000, description: 'Plano VERTAL', customer, expiresIn: 3600 });
assert.equal(pix.status, 'PENDING'); assert.equal(pix.fee, 49); assert.equal(pix.netAmount, 951); // taxa da Dona Maria Pay não muda
assert.ok(isValidBrCode(pix.brCode!));
const created = reqs.at(-1)!;
assert.equal(created.path, '/v2/invoices');
assert.deepEqual(created.body.payment_forms, ['PIX']);
assert.deepEqual(created.body.customer, { name: 'Ana Souza', email: 'ana@exemplo.com', document: { identity: '52998224725', type: 'CPF' } });
assert.deepEqual(created.body.services, [{ name: 'Plano VERTAL', description: 'Plano VERTAL', amount: 1000 }]);
assert.equal(created.body.payment_terms.due_date, dateInSP(3600));
const pixRow = (await store.getCharge(pix.id, merchantId))!;
assert.equal(pixRow.provider, 'cora'); assert.match(pixRow.txid, /^inv_/); // a fatura da Cora identifica a cobrança
assert.equal(created.body.code.length, 25);
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING'); // consulta na Cora: ainda OPEN
assert.equal(tokens, 1);

// webhook da Cora: token errado é recusado; o certo confirma pela API antes de marcar como pago
assert.equal((await coraHook(pixRow.txid, 'invoice.PAID', 'errado')).status, 403);
let res = await coraHook(pixRow.txid);
assert.equal(res.status, 200); await app.settlePsp();
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING'); // a Cora ainda diz OPEN: não confia só no aviso
payInvoice(pixRow.txid);
res = await coraHook(pixRow.txid, 'invoice.paid'); // gatilho comparado sem diferenciar maiúsculas
assert.equal(res.status, 200); await app.settlePsp();
const paidPix = await sp.pix.get(pix.id);
assert.equal(paidPix.status, 'PAID'); assert.ok(paidPix.paidAt);
await waitFor(() => events.some(e => e.event === 'charge.paid' && e.data.id === pix.id));
assert.equal((await coraHook('inv_desconhecido')).status, 200); // fatura de fora da Dona Maria Pay: 200 para a Cora não repetir
assert.equal((await coraHook(pixRow.txid, 'invoice.CANCELED')).status, 200); await app.settlePsp();
assert.equal((await sp.pix.get(pix.id)).status, 'PAID');
console.log('✔ Cora Pix: QR v2, cliente obrigatório, mínimo R$ 5,00, webhook com token + consulta da fatura, charge.paid');

// token em cache por 24 h; 401 renova uma vez
assert.equal(tokens, 1);
fail401 = 1;
const p2 = await sp.pix.create({ amount: 700, customer });
assert.equal(tokens, 2); assert.equal(p2.status, 'PENDING');

// cancelamento cancela na Cora (DELETE /v2/invoices/:id)
const p2Row = (await store.getCharge(p2.id, merchantId))!;
assert.equal((await sp.pix.cancel(p2.id)).status, 'CANCELLED');
assert.deepEqual([reqs.at(-1)!.method, reqs.at(-1)!.path], ['DELETE', `/v2/invoices/${p2Row.txid}`]);
assert.equal(invoices.get(p2Row.txid).status, 'CANCELLED');

// stage: simulate-payment com chave live usa POST /v2/invoices/pay e confirma na consulta
const p3 = await sp.pix.create({ amount: 900, customer });
assert.equal((await sp.pix.simulatePayment(p3.id)).status, 'PAID');
assert.ok(reqs.some(r => r.path === '/v2/invoices/pay' && r.body.id === (invoices.get([...invoices.keys()].at(-1)!).id)));

// pago depois de expirar: o QR da Cora continua pagável, então o webhook ainda marca como pago
const p4 = await sp.pix.create({ amount: 600, customer, expiresIn: 60 });
const p4Row = (await store.getCharge(p4.id, merchantId))!;
await store.updateCharge(p4.id, { status: 'EXPIRED' });
payInvoice(p4Row.txid);
await coraHook(p4Row.txid); await app.settlePsp();
assert.equal((await sp.pix.get(p4.id)).status, 'PAID');
console.log('✔ Cora: token em cache (24 h) e renovado no 401, cancelamento, pagamento em stage, pagamento após expirar');

// ---------- boleto (com Pix) ----------
const due = addMonths(todaySP(), 1);
const bol = await sp.boletos.create({ amount: 15000, dueDate: due, description: 'Mensalidade', customer: { ...customer, taxId: '65.822.139/0001-66' }, finePercent: 2, interestMonthly: 1 });
const bolReq = reqs.at(-1)!;
assert.deepEqual(bolReq.body.payment_forms, ['BANK_SLIP', 'PIX']);
assert.deepEqual(bolReq.body.customer.document, { identity: '65822139000166', type: 'CNPJ' });
assert.deepEqual(bolReq.body.payment_terms, { due_date: due, fine: { rate: 2 }, interest: { rate: 1 } });
assert.equal(bol.fee, 525);
assert.ok(isValidBrCode(bol.brCode!)); // o Pix do boleto
assert.ok(isValidBarcode(bol.boleto!.barcode)); assert.match(bol.boleto!.digitableLine, /^\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}$/);
assert.match(bol.boleto!.pdfUrl!, /^https:\/\/storage\.example\/inv_.+\.pdf$/);
assert.match(bol.boleto!.providerChargeId, /^inv_/);
await assert.rejects(sp.boletos.create({ amount: 999, dueDate: due, description: 'x', customer }), /Boleto a partir de R\$ 10,00/);
payInvoice(bol.boleto!.providerChargeId);
await coraHook(bol.boleto!.providerChargeId); await app.settlePsp();
assert.equal((await sp.boletos.get(bol.id)).status, 'PAID');
const bol2 = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Avulso', customer });
assert.equal((await sp.boletos.simulatePayment(bol2.id)).status, 'PAID');
const bol3 = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Cancelar', customer });
assert.equal((await sp.boletos.cancel(bol3.id)).status, 'CANCELLED');
assert.equal(invoices.get(bol3.boleto!.providerChargeId).status, 'CANCELLED');
const car = await sp.boletos.createCarne({ totalAmount: 30000, installments: 3, firstDueDate: due, description: 'Curso', customer });
assert.equal(car.parcels.length, 3);
assert.deepEqual(car.parcels.map((p: any) => p.boleto!.dueDate), [due, addMonths(due, 1), addMonths(due, 2)]);
assert.ok(car.parcels.every((p: any) => p.brCode && /^inv_/.test(p.boleto!.providerChargeId)));
console.log('✔ Cora boleto: emissão com Pix, multa e juros, linha digitável, webhook, stage, cancelamento, carnê (uma fatura por parcela)');

// ---------- v2: checkout transparente, checkout hospedado, reembolso ----------
const sp2 = sp.v2;
const tx = await sp2.transparents.create({ method: 'PIX', data: { amount: 2500, customer } });
assert.ok(isValidBrCode(tx.brCode!));
assert.equal((await sp2.transparents.simulatePayment(tx.id)).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'transparent.completed' && e.data.transparent?.id === tx.id || e.event === 'transparent.completed' && JSON.stringify(e.data).includes(tx.id)));
const ref = await fetch(`${B}/v2/transparents/refund`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tx.id }) }).then(r => r.json());
assert.equal(ref.success, false); assert.equal(ref.error, 'Reembolso indisponível para este provedor no momento.');
assert.equal((await sp2.transparents.get(tx.id)).status, 'PAID');

const txBol = await fetch(`${B}/v2/transparents/create`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO', data: { amount: 999, customer } }) }).then(r => r.json());
assert.equal(txBol.error, 'Boleto a partir de R$ 10,00 (1000 centavos)');
const txNoCustomer = await fetch(`${B}/v2/transparents/create`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX', data: { amount: 1000 } }) }).then(r => r.json());
assert.match(txNoCustomer.error, /exige nome e CPF\/CNPJ/);
const prod = await sp2.products.create({ externalId: 'curso', name: 'Curso', price: 4990 });
const ck = await sp2.checkouts.create({ items: [{ id: prod.id, quantity: 1 }] });
const start = await fetch(`${B}/pay/${ck.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX', customer }) }).then(r => r.json());
assert.ok(start.data?.chargeId, JSON.stringify(start));
const ckRow = (await store.getCharge(start.data.chargeId, merchantId))!;
assert.equal(ckRow.provider, 'cora');
payInvoice(ckRow.txid);
await coraHook(ckRow.txid); await app.settlePsp();
assert.equal((await sp2.checkouts.get({ id: ck.id })).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'checkout.completed'));
const ckBol = await fetch(`${B}/pay/${(await sp2.checkouts.create({ items: [{ id: prod.id, quantity: 2 }], methods: ['PIX', 'BOLETO'] })).id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO', customer }) }).then(r => r.json());
assert.ok(ckBol.data?.chargeId, JSON.stringify(ckBol)); // boleto disponível em produção com BOLETO_PROVIDER=cora
console.log('✔ Cora v2: transparente (stage), checkout hospedado pago pelo webhook, checkout.completed, reembolso indisponível');

// ---------- produção: sem simulação ----------
const appProd = createApp(store, { rateLimitPerSecond: 1_000_000, coraClient: coraClient({ fetch: coraFetch('production'), env: 'production' }) });
const serverProd = serve({ fetch: appProd.fetch, port: 4022 });
const spProd = new MariaPay(liveKey, { baseUrl: 'http://localhost:4022' });
const pp = await spProd.pix.create({ amount: 1000, customer });
await assert.rejects(spProd.pix.simulatePayment(pp.id), /Disponível apenas com chave sp_test_/);
const errLive = await fetch('http://localhost:4022/v2/transparents/simulate-payment?id=x', { method: 'POST', headers: { Authorization: `Bearer ${liveKey}` } }).then(r => r.json());
assert.match(errLive.error, /only available in dev mode/);

// cadastro do webhook na Cora: mesma URL, mesmo Idempotency-Key, sem duplicar
const client = coraClient({ fetch: coraFetch('stage') });
const e1 = await registerCoraWebhook('https://api.exemplo.com/psp/cora/tok', client);
const e2 = await registerCoraWebhook('https://api.exemplo.com/psp/cora/tok', client);
assert.equal(e1.id, e2.id); assert.equal(endpoints.length, 1);
assert.deepEqual([e1.resource, e1.trigger], ['invoice', 'paid']);
console.log('✔ Cora produção: simulate-payment recusado; cadastro de webhook idempotente\n\n🎯 Testes da Cora passaram');

server.close(); serverProd.close(); hook.close();
process.exit(0);
