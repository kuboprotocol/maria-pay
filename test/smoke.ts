// Teste de ponta a ponta: Pix, chaves, QR estático, boleto, carnê, taxas, saldo, webhooks e checkout
import { createServer } from 'node:http';
import { serve } from '@hono/node-server';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { addMonths, barcodeToLine, dueFactor, isValidBarcode, mod10, splitInstallments } from '../src/boleto.js';
import { buildStaticBrCode, crc16, isValidBrCode } from '../src/brcode.js';
import { FEES } from '../src/fees.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId } from '../src/ids.js';
import { MemoryStore } from '../src/store.js';
import { isCNPJ, isCPF, todaySP } from '../src/validate.js';
import { parsePermissions } from '../src/permissions.js';
import { MariaPay, MARIAPAY_WEBHOOK_PUBLIC_KEY as SDK_PUBLIC_KEY } from '../sdk/index.js';
import { createHmac } from 'node:crypto';
import { isPrivateIp, setWebhookRetrySchedule, signBody, MARIAPAY_WEBHOOK_PUBLIC_KEY, verifyWebhook, webhookSignatureKey } from '../src/webhooks.js';

// ---------- unidades ----------
assert.equal(crc16('123456789'), '29B1');
const code = buildStaticBrCode({ pixKey: '65822139000166', merchantName: 'VERTAL COMPANY', merchantCity: 'São Paulo', amountCents: 1990, txid: 'ABC123' });
assert.ok(isValidBrCode(code) && code.includes('540519.90'));
assert.equal(dueFactor('2025-02-22'), '1000');        // reinício do fator FEBRABAN
assert.equal(dueFactor('2025-02-21'), '9999');
assert.equal(mod10('001905009'), 5); // 1º campo de 00190.50095
// boleto real conhecido (Banco do Brasil, exemplo público FEBRABAN)
assert.ok(isValidBarcode('00193373700000001000500940144816060680935031'));
assert.equal(barcodeToLine('00193373700000001000500940144816060680935031'), '00190.50095 40144.816069 06809.350314 3 37370000000100');
assert.deepEqual(splitInstallments(1000, 3), [334, 333, 333]);
assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
assert.ok(isCPF('529.982.247-25') && !isCPF('111.111.111-11') && isCNPJ('65.822.139/0001-66'));
assert.equal(FEES.pix, 49); assert.equal(FEES.boleto, 525);
// assinatura dos webhooks: chave pública fixa de 256 caracteres, base64(HMAC-SHA256(corpo, chave))
assert.match(MARIAPAY_WEBHOOK_PUBLIC_KEY, /^[A-Za-z0-9]{256}$/);
assert.equal(SDK_PUBLIC_KEY, MARIAPAY_WEBHOOK_PUBLIC_KEY);
assert.equal(webhookSignatureKey(), MARIAPAY_WEBHOOK_PUBLIC_KEY);
assert.equal(signBody('{"a":1}'), createHmac('sha256', MARIAPAY_WEBHOOK_PUBLIC_KEY).update('{"a":1}').digest('base64'));
process.env.WEBHOOK_SIGNATURE_KEY = 'outra-chave';
assert.notEqual(signBody('{"a":1}'), createHmac('sha256', MARIAPAY_WEBHOOK_PUBLIC_KEY).update('{"a":1}').digest('base64'));
delete process.env.WEBHOOK_SIGNATURE_KEY;
const sec32 = 'x'.repeat(32);
assert.ok(verifyWebhook('{"a":1}', { secret: sec32, signature: signBody('{"a":1}') }, sec32));
assert.ok(!verifyWebhook('{"a":2}', { secret: sec32, signature: signBody('{"a":1}') }, sec32));
assert.ok(!verifyWebhook('{"a":1}', { secret: 'y'.repeat(32), signature: signBody('{"a":1}') }, sec32));
for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
  assert.ok(isPrivateIp(ip), ip);
for (const ip of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111']) assert.ok(!isPrivateIp(ip), ip);
console.log('✔ Unidades: BR Code, boleto FEBRABAN, CPF/CNPJ, taxas, assinatura de webhook, IPs privados');

// ---------- servidor ----------
const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const testKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'test', hash: hashKey(testKey), prefix: '' });
// a suíte faz mais de 100 req/s; o limite real é testado num segundo servidor (porta 4012)
// http://localhost só é aceito com allowInsecureWebhooks (testes / modo memória); o servidor 4013 é o de produção (só HTTPS público)
const api = serve({ fetch: createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true }).fetch, port: 4010 });
const apiLimited = serve({ fetch: createApp(store, { allowInsecureWebhooks: true }).fetch, port: 4012 });
const apiStrict = serve({ fetch: createApp(store, { rateLimitPerSecond: 1_000_000 }).fetch, port: 4013 });

interface Hit { path: string; body: string; ts: string; sig: string; secretHeader: string; secretQuery: string | null; signature: string; ua: string; legacyTs: string; legacySig: string; ev: string; legacyEv: string }
const hits: Hit[] = [];
const hitsOn = (path: string) => hits.filter(h => h.path === path);
const events: Hit[] = []; // URL da v1 (/hook)
const STATUS: Record<string, number> = { '/h401': 401, '/h500': 500, '/h410': 410 };
const hook = createServer((req, res) => {
  let body = ''; req.on('data', d => (body += d));
  req.on('end', () => {
    const u = new URL(req.url!, 'http://localhost');
    const h: Hit = {
      path: u.pathname, body, ts: String(req.headers['x-mariapay-timestamp']), sig: String(req.headers['x-mariapay-signature']),
      legacyTs: String(req.headers['x-sniperpay-timestamp']), legacySig: String(req.headers['x-sniperpay-signature']),
      ev: String(req.headers['x-mariapay-event']), legacyEv: String(req.headers['x-sniperpay-event']),
      secretHeader: String(req.headers['x-webhook-secret']), secretQuery: u.searchParams.get('webhookSecret'),
      signature: String(req.headers['x-webhook-signature']), ua: String(req.headers['user-agent']),
    };
    hits.push(h);
    if (h.path === '/hook') events.push(h);
    res.statusCode = STATUS[h.path] ?? 200; res.end('ok');
  });
}).listen(4011);

const sp = new MariaPay(testKey, { baseUrl: 'http://localhost:4010' });
await assert.rejects(new MariaPay('sp_test_errada', { baseUrl: 'http://localhost:4010' }).pix.list(), /API key inválida/);
const { secret } = await sp.webhooks.setUrl('http://localhost:4011/hook');

// taxas
const fees = await sp.fees();
assert.equal(fees.find(f => f.method === 'boleto')!.fee, 525);
assert.ok(!JSON.stringify(fees).toLowerCase().includes('abacate'));
console.log('✔ Taxas:', fees.map(f => `${f.method} ${f.feeFormatted}`).join(' · '));

// chaves Pix
const k = await sp.pix.keys.create();
assert.equal(k.type, 'evp');
await assert.rejects(sp.pix.keys.create('chave-invalida'), /inválida/);
assert.equal((await sp.pix.keys.create('financeiro@vertal.company')).type, 'email');
assert.equal((await sp.pix.keys.list())[0].key, 'financeiro@vertal.company');
console.log('✔ Chave Pix aleatória gerada:', k.key);

// Pix de valor fixo
const st = await sp.pix.staticQr({ amount: 2500, description: 'Doacao' });
assert.ok(isValidBrCode(st.brCode) && st.brCode.includes('financeiro@vertal.company') && st.brCode.includes('540525.00'));
console.log('✔ QR Pix com valor fixo');

// cobrança Pix
const charge = await sp.pix.create({ amount: 1000, description: 'Plano VERTAL', metadata: { pedido: 42 } });
assert.equal(charge.status, 'PENDING'); assert.equal(charge.fee, 49); assert.equal(charge.netAmount, 951);
assert.ok(isValidBrCode(charge.brCode!) && charge.brCode!.includes('financeiro@vertal.company'));
await assert.rejects(sp.pix.create({ amount: 50 }), /mínimo/);
assert.equal((await sp.pix.simulatePayment(charge.id)).status, 'PAID');
console.log('✔ Cobrança Pix criada e paga');

// boleto
const due = addMonths(todaySP(), 1);
const customer = { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@x.com' };
await assert.rejects(sp.boletos.create({ amount: 5000, dueDate: due, description: 'x', customer: { ...customer, taxId: '123' } }), /CPF ou CNPJ/);
await assert.rejects(sp.boletos.create({ amount: 5000, dueDate: '2020-01-01', description: 'x', customer }), /passado/);
const bol = await sp.boletos.create({ amount: 15000, dueDate: due, description: 'Mensalidade', customer, finePercent: 2, interestMonthly: 1 });
assert.equal(bol.kind, 'boleto'); assert.equal(bol.fee, 525);
assert.ok(isValidBarcode(bol.boleto!.barcode)); assert.equal(bol.boleto!.digitableLine, barcodeToLine(bol.boleto!.barcode));
assert.ok(bol.boleto!.barcode.slice(9, 19) === '0000015000');
assert.ok(isValidBrCode(bol.brCode!)); // boleto híbrido: também paga com Pix
console.log('✔ Boleto:', bol.boleto!.digitableLine);

// carnê
const car = await sp.boletos.createCarne({ totalAmount: 120000, installments: 12, firstDueDate: due, description: 'Curso VERTAL', customer });
assert.equal(car.parcels.length, 12);
assert.equal(car.parcels.reduce((s, p) => s + p.amount, 0), 120000);
assert.equal(car.parcels[11].boleto!.dueDate, addMonths(due, 11));
assert.ok(car.parcels.every(p => isValidBarcode(p.boleto!.barcode) && p.boleto!.installments === 12));
await assert.rejects(sp.boletos.createCarne({ totalAmount: 1000, installments: 12, firstDueDate: due, description: 'x', customer }), /Boleto a partir de R\$ 10,00/);
await assert.rejects(sp.boletos.createCarne({ totalAmount: 11999, installments: 12, firstDueDate: due, description: 'x', customer }), /cada parcela/); // 12 × R$ 9,99
const car12 = await sp.boletos.createCarne({ totalAmount: 12000, installments: 12, firstDueDate: due, description: 'Doze de dez', customer });
assert.ok(car12.parcels.every(p => p.amount === 1000)); // 12 × R$ 10,00: no limite
await assert.rejects(sp.boletos.create({ amount: 999, dueDate: due, description: 'x', customer }), /Boleto a partir de R\$ 10,00/);
assert.equal((await sp.boletos.create({ amount: 1000, dueDate: due, description: 'Dez reais', customer })).amount, 1000);
console.log('✔ Boleto e carnê: a partir de R$ 10,00 (cada parcela)');
await sp.boletos.simulatePayment(car.parcels[0].id);
const car2 = await sp.boletos.getCarne(car.carnetId);
assert.equal(car2.paidInstallments, 1);
assert.equal(car2.parcels[0].boleto!.installment, 1);
console.log('✔ Carnê 12x criado; parcela 1 paga');

// saldo
const bal = await sp.balance();
assert.equal(bal.paidCount, 2);
assert.equal(bal.gross, 1000 + 10000);
assert.equal(bal.fees, 49 + 525);
assert.equal(bal.net, 11000 - (49 + 525));
console.log(`✔ Saldo: bruto R$ ${bal.gross / 100} · taxas R$ ${bal.fees / 100} · líquido R$ ${bal.net / 100}`);

// webhooks
await new Promise(r => setTimeout(r, 300));
assert.equal(events.length, 2);
for (const e of events) {
  assert.ok(MariaPay.verifyWebhook(e.body, { timestamp: e.ts, signature: e.sig }, secret)); // headers antigos da v1 continuam
  assert.ok(MariaPay.verifyWebhook(e.body, { secret: e.secretHeader, signature: e.signature }, secret)); // esquema novo também
  assert.equal(e.secretQuery, secret); assert.ok(e.ua.startsWith('MariaPay/1.5'));
  assert.equal(e.legacyTs, e.ts); assert.equal(e.legacySig, e.sig); assert.equal(e.legacyEv, e.ev); assert.ok(e.ev.startsWith('charge.')); // nomes antigos X-SniperPay-* com os mesmos valores
}
assert.ok(!MariaPay.verifyWebhook(events[0].body + ' ', { secret: events[0].secretHeader, signature: events[0].signature }, secret));
assert.deepEqual(events.map(e => JSON.parse(e.body).data.kind).sort(), ['boleto', 'pix']);
console.log('✔ Webhooks v1 (pix e boleto): headers antigos + X-Webhook-Secret, ?webhookSecret= e X-Webhook-Signature');

// checkout
const pPix = await fetch(`http://localhost:4010/pay/${charge.id}`).then(r => r.text());
assert.ok(pPix.includes('Pagamento confirmado'));
const pBol = await fetch(`http://localhost:4010/pay/${car.parcels[1].id}`).then(r => r.text());
assert.ok(pBol.includes('Parcela 2 de 12') && pBol.includes('Linha digitável') && pBol.includes('ou pague na hora com Pix'));
assert.equal((await fetch('http://localhost:4010/logo.png')).headers.get('content-type'), 'image/png');
for (const a of ['/og.png', '/favicon.ico', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/logo-full.png', '/manifest.webmanifest'])
  assert.equal((await fetch('http://localhost:4010' + a)).status, 200, a);
const home = await fetch('http://localhost:4010/', { headers: { Accept: 'text/html' } }).then(r => r.text());
assert.ok(home.includes('og:image') && home.includes('/logo-mark.png'));
assert.ok(pBol.includes('og:image') && pBol.includes('apple-touch-icon'));
const docs = await fetch('http://localhost:4010/docs').then(r => r.text());
assert.ok(docs.includes('R$\u00a00,49') && docs.includes('R$\u00a00,25') && docs.includes('R$\u00a05,25') && docs.includes('R$\u00a03,15') && docs.includes('R$\u00a094,75') && docs.includes('R$\u00a096,85') && docs.includes('5,04%') && !/abacate/i.test(docs));
console.log('✔ Checkout Pix e boleto com a logo · /docs com taxas reais');

// cancelamento
const c2 = await sp.pix.create({ amount: 500 });
assert.equal((await sp.pix.cancel(c2.id)).status, 'CANCELLED');
assert.equal((await sp.boletos.cancel(bol.id)).status, 'CANCELLED');
await assert.rejects(sp.boletos.get(charge.id), /não encontrada/); // Pix não aparece como boleto
console.log('✔ Cancelamentos');

// =====================================================================
// API v2
// =====================================================================
const B = 'http://localhost:4010';
type R = { status: number; body: any; headers: Headers };
async function call(method: string, path: string, body?: unknown, key: string | null = testKey): Promise<R> {
  const res = await fetch(B + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
const okv2 = async (method: string, path: string, body?: unknown, key?: string) => {
  const r = await call(method, path, body, key);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  assert.equal(r.body.success, true); assert.equal(r.body.error, null);
  return r.body.data;
};
const errv2 = async (status: number, re: RegExp, method: string, path: string, body?: unknown, key?: string | null) => {
  const r = await call(method, path, body, key);
  assert.equal(r.status, status, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  assert.equal(r.body.success, false); assert.equal(r.body.data, null);
  assert.match(r.body.error, re);
};
const v2Events = () => events.map(e => ({ ...e, json: JSON.parse(e.body) })).filter(e => e.json.apiVersion === 2);
const waitEvents = async (n: number) => { for (let i = 0; i < 40 && v2Events().length < n; i++) await new Promise(r => setTimeout(r, 50)); assert.equal(v2Events().length, n); };
const sp2 = sp.v2;

// autenticação, envelope e limite
await errv2(401, /^Unauthorized$/, 'GET', '/v2/products/list', undefined, null);
await errv2(401, /Invalid or inactive API key/, 'GET', '/v2/products/list', undefined, 'sp_test_naoexiste');
await errv2(404, /Invalid API call/, 'GET', '/v2/nada/aqui');
const head = await call('GET', '/v2/products/list');
assert.ok(head.headers.get('ratelimit-limit') && head.headers.get('ratelimit-remaining') && head.headers.get('ratelimit-reset'));
assert.deepEqual(head.body.pagination, { hasMore: false, next: null, before: null });
console.log('✔ v2: autenticação, envelope { data, success, error } e headers RateLimit-*');

// ---------- produtos ----------
const camiseta = await sp2.products.create({ externalId: 'camiseta', name: 'Camiseta Premium', price: 8990, description: 'Algodão' });
assert.ok(camiseta.id.startsWith('prod_')); assert.equal(camiseta.status, 'ACTIVE'); assert.equal(camiseta.devMode, true); assert.equal(camiseta.cycle, null);
const caneca = await sp2.products.create({ externalId: 'caneca', name: 'Caneca', price: 3500 });
const plano = await sp2.products.create({ externalId: 'plano-mensal', name: 'Plano Mensal', price: 4990, cycle: 'MONTHLY', trialDays: 7 });
assert.equal(plano.cycle, 'MONTHLY'); assert.equal(plano.trialDays, 7);
await errv2(400, /externalId already exists/, 'POST', '/v2/products/create', { externalId: 'camiseta', name: 'x', price: 100, currency: 'BRL' });
await errv2(400, /price must be at least 1/, 'POST', '/v2/products/create', { externalId: 'zero', name: 'x', price: 0, currency: 'BRL' });
await errv2(400, /trialDays must be between 1 and 90/, 'POST', '/v2/products/create', { externalId: 't', name: 'x', price: 100, cycle: 'MONTHLY', trialDays: 91 });
await errv2(422, /name/, 'POST', '/v2/products/create', { externalId: 'semnome', price: 100 });
assert.equal((await sp2.products.get({ externalId: 'caneca' })).id, caneca.id);
assert.equal((await sp2.products.get({ name: 'Camiseta Premium' })).id, camiseta.id);
await errv2(400, /Provide id, externalId or name/, 'GET', '/v2/products/get');
const lixo = await sp2.products.create({ externalId: 'lixo', name: 'Lixo', price: 100 });
assert.equal((await sp2.products.delete(lixo.id)).status, 'ARCHIVED');
await errv2(400, /Product not found/, 'GET', `/v2/products/get?id=${lixo.id}`);
const pg1 = await sp2.products.list({ limit: 2 });
assert.equal(pg1.data.length, 2); assert.equal(pg1.pagination.hasMore, true); assert.ok(pg1.pagination.next);
const pg2 = await sp2.products.list({ limit: 2, after: pg1.pagination.next! });
assert.equal(pg2.data.length, 1); assert.equal(pg2.pagination.hasMore, false);
assert.deepEqual([...pg1.data, ...pg2.data].map(p => p.id).sort(), [camiseta.id, caneca.id, plano.id].sort()); // arquivado não aparece
assert.equal((await sp2.products.list({ status: 'ARCHIVED' })).data[0].id, lixo.id);
console.log('✔ v2 produtos: create, list (cursor), get por id/externalId/name, delete (arquiva)');

// ---------- clientes ----------
const maria = await sp2.customers.create({ email: 'Maria@Exemplo.com', name: 'Maria', taxId: '529.982.247-25', metadata: { plano: 'pro' } });
assert.ok(maria.id.startsWith('cust_')); assert.equal(maria.taxId, '52998224725'); assert.equal(maria.email, 'maria@exemplo.com'); assert.equal(maria.country, 'BR');
const maria2 = await sp2.customers.create({ email: 'outro@exemplo.com', name: 'Maria Silva', taxId: '52998224725', cellphone: '(11) 99999-0000', metadata: { plano: 'free' } });
assert.equal(maria2.id, maria.id); assert.equal(maria2.name, 'Maria Silva'); assert.equal(maria2.email, 'outro@exemplo.com');
assert.deepEqual(maria2.metadata, { plano: 'pro' }); // metadata não muda no upsert
const porCel = await sp2.customers.create({ email: 'outro@exemplo.com', name: 'Maria S.' });
assert.equal(porCel.id, maria.id); // achou pelo e-mail
await errv2(400, /Invalid taxId/, 'POST', '/v2/customers/create', { email: 'a@b.com', taxId: '123' });
await errv2(422, /email/, 'POST', '/v2/customers/create', { name: 'Sem email' });
await errv2(400, /address.state must be 2/, 'POST', '/v2/customers/create', { email: 'end@b.com', address: { zipCode: '01310-100', street: 'Av Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SPP' } });
const joao = await sp2.customers.create({ email: 'joao@exemplo.com', name: 'João', zipCode: '01310-100' });
assert.equal(joao.zipCode, '01310100');
assert.equal((await sp2.customers.get({ taxId: '529.982.247-25' })).id, maria.id);
assert.equal((await sp2.customers.get({ email: 'joao@exemplo.com' })).id, joao.id);
assert.equal((await sp2.customers.list()).data.length, 2);
assert.ok((await sp2.customers.delete(joao.id)).id);
await errv2(400, /Customer not found/, 'GET', '/v2/customers/get?email=joao@exemplo.com');
assert.equal((await sp2.customers.list()).data.length, 1);
console.log('✔ v2 clientes: upsert por CPF/CNPJ > e-mail > celular, get, list, delete (soft)');

// ---------- cupons ----------
const dez = await sp2.coupons.create({ code: 'bemvindo10', discountKind: 'PERCENTAGE', discount: 1000, maxRedeems: 3, notes: 'boas-vindas' });
assert.equal(dez.id, 'BEMVINDO10'); assert.equal(dez.status, 'ACTIVE'); assert.equal(dez.redeemsCount, 0);
const dezDeNovo = await sp2.coupons.create({ code: 'BEMVINDO10', discountKind: 'FIXED', discount: 5000, maxRedeems: -1 });
assert.equal(dezDeNovo.discountKind, 'PERCENTAGE'); assert.equal(dezDeNovo.discount, 1000); // idempotente
await errv2(400, /Discount must be greater than 100/, 'POST', '/v2/coupons/create', { code: 'F1', discountKind: 'FIXED', discount: 50, maxRedeems: -1 });
await errv2(400, /maxRedeems must be -1 or a positive integer/, 'POST', '/v2/coupons/create', { code: 'F2', discountKind: 'FIXED', discount: 500, maxRedeems: 0 });
await errv2(400, /at most 10000/, 'POST', '/v2/coupons/create', { code: 'F3', discountKind: 'PERCENTAGE', discount: 10001, maxRedeems: -1 });
await errv2(400, /start date must be after today/, 'POST', '/v2/coupons/create', { code: 'F4', discountKind: 'FIXED', discount: 500, maxRedeems: -1, startsAt: '2020-01-01T00:00:00-03:00' });
await errv2(400, /Invalid expiresAt/, 'POST', '/v2/coupons/create', { code: 'F5', discountKind: 'FIXED', discount: 500, maxRedeems: -1, expiresAt: 'amanhã' });
const natal = await sp2.coupons.create({ code: 'NATAL20', discountKind: 'FIXED', discount: 2000, maxRedeems: 50, expiresAt: addMonths(todaySP(), 1) + 'T23:59:59-03:00' });
assert.ok(natal.expiresAt);
await sp2.coupons.create({ code: 'GRATIS', discountKind: 'PERCENTAGE', discount: 10000, maxRedeems: -1 });
await sp2.coupons.create({ code: 'UMAVEZ', discountKind: 'FIXED', discount: 100, maxRedeems: 1 });
assert.equal((await sp2.coupons.toggle('natal20')).status, 'DISABLED');
assert.equal((await sp2.coupons.list({ status: 'DISABLED' })).data[0].id, 'NATAL20');
assert.equal((await sp2.coupons.toggle('NATAL20')).status, 'ACTIVE');
await sp2.coupons.create({ code: 'APAGAR', discountKind: 'FIXED', discount: 100, maxRedeems: -1 });
assert.equal((await sp2.coupons.delete('APAGAR')).id, 'APAGAR');
await errv2(400, /Coupon not found/, 'GET', '/v2/coupons/get?id=APAGAR');
assert.equal((await sp2.coupons.get('bemvindo10')).notes, 'boas-vindas');
assert.equal((await sp2.coupons.list()).data.length, 4);
console.log('✔ v2 cupons: create (idempotente por código), list, get, toggle, delete; PERCENTAGE e FIXED');

// ---------- checkout hospedado ----------
const ck = await sp2.checkouts.create({
  items: [{ id: camiseta.id, quantity: 2 }, { id: 'caneca' }, { id: camiseta.id, quantity: 9 }],
  methods: ['PIX', 'BOLETO'], coupons: ['bemvindo10'], externalId: 'pedido-1', metadata: { pedido: 1 },
  completionUrl: 'https://loja.exemplo/obrigado', returnUrl: 'https://loja.exemplo/carrinho',
});
assert.ok(ck.id.startsWith('bill_')); assert.equal(ck.status, 'PENDING'); assert.equal(ck.frequency, 'ONE_TIME');
assert.equal(ck.amount, 8990 * 2 + 3500); // item repetido: vale o primeiro
assert.deepEqual(ck.items, [{ id: camiseta.id, quantity: 2 }, { id: caneca.id, quantity: 1 }]);
assert.equal(ck.url, `/pay/${ck.id}`.replace(/^/, ck.url.slice(0, ck.url.indexOf('/pay/'))));
assert.equal((await sp2.checkouts.create({ items: [{ id: caneca.id }], externalId: 'pedido-1' })).id, ck.id); // dedupe por externalId
await errv2(400, /CARD not available yet/, 'POST', '/v2/checkouts/create', { items: [{ id: caneca.id, quantity: 1 }], methods: ['PIX', 'CARD'] });
await errv2(400, /Product prod_nao not found/, 'POST', '/v2/checkouts/create', { items: [{ id: 'prod_nao', quantity: 1 }] });
await errv2(400, /Could not find coupons NAOEXISTE/, 'POST', '/v2/checkouts/create', { items: [{ id: caneca.id, quantity: 1 }], coupons: ['naoexiste'] });
await errv2(400, /dueDate requires BOLETO/, 'POST', '/v2/checkouts/create', { items: [{ id: caneca.id, quantity: 1 }], dueDate: addMonths(todaySP(), 1) });
await errv2(400, /Customer not found/, 'POST', '/v2/checkouts/create', { items: [{ id: caneca.id, quantity: 1 }], customerId: 'cust_x' });
await errv2(422, /items/, 'POST', '/v2/checkouts/create', { methods: ['PIX'] });

const page = await fetch(`${B}/pay/${ck.id}`).then(r => r.text());
assert.ok(page.includes('Pagamento para') && page.includes('Loja') && page.includes('Camiseta Premium') && page.includes('× 2'));
assert.ok(page.includes('Cupom de desconto') && page.includes('Seus dados') && page.includes('Boleto') && page.includes('Ambiente de teste'));
const quote = await fetch(`${B}/pay/${ck.id}/quote?coupon=bemvindo10`).then(r => r.json());
assert.deepEqual(quote.data, { subtotal: 21480, discount: 2148, total: 19332, coupon: 'BEMVINDO10', boletoAvailable: true });
assert.match((await fetch(`${B}/pay/${ck.id}/quote?coupon=NATAL20`).then(r => r.json())).error, /Cupom não encontrado/); // não liberado neste checkout
const startBad = await fetch(`${B}/pay/${ck.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX', customer: { name: 'Ana', email: 'ana@x.com', taxId: '111' } }) }).then(r => r.json());
assert.match(startBad.error, /CPF ou CNPJ/);
const start = await fetch(`${B}/pay/${ck.id}/start`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'PIX', coupon: 'BEMVINDO10', customer: { name: 'Ana Souza', email: 'ana@exemplo.com', taxId: '65.822.139/0001-66' }, utm: { source: 'instagram', campaign: 'black-friday' } }),
}).then(r => r.json());
assert.ok(start.data.url.startsWith('/pay/pix_char_'), JSON.stringify(start));
const ckChargeId = start.data.chargeId as string;
const chargePage = await fetch(B + start.data.url).then(r => r.text());
assert.ok(chargePage.includes('R$\u00a0193,32') && chargePage.includes('COPIAR CÓDIGO PIX'));
const ckCharge = await sp.pix.get(ckChargeId);
assert.equal(ckCharge.amount, 19332); assert.ok(isValidBrCode(ckCharge.brCode!));
const ana = await sp2.customers.get({ taxId: '65822139000166' });
assert.equal(ana.name, 'Ana Souza');
assert.equal((await sp2.checkouts.get({ id: ck.id })).customerId, ana.id);
await errv2(400, /Só é possível reembolsar cobranças pagas/, 'POST', '/v2/checkouts/refund', { id: ck.id });

await sp.pix.simulatePayment(ckChargeId); // pagamento confirmado pelo PSP (aqui, simulado)
const ckPaid = await sp2.checkouts.get({ externalId: 'pedido-1' });
assert.equal(ckPaid.status, 'PAID'); assert.equal(ckPaid.paidAmount, 19332);
assert.equal((await sp2.coupons.get('BEMVINDO10')).redeemsCount, 1);
assert.equal((await sp2.checkouts.list({ status: 'PAID' })).data[0].id, ck.id);
assert.equal((await sp2.checkouts.get({ customerId: ana.id })).id, ck.id);
assert.ok((await fetch(`${B}/pay/${ck.id}`).then(r => r.text())).includes('Pagamento confirmado'));
assert.ok((await fetch(`${B}/pay/${ckChargeId}`).then(r => r.text())).includes('https://loja.exemplo/obrigado'));
const again = await fetch(`${B}/pay/${ck.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX' }) }).then(r => r.json());
assert.match(again.error, /já foi concluído/);

await waitEvents(1);
const evPaid = v2Events()[0];
assert.ok(MariaPay.verifyWebhook(evPaid.body, { secret: evPaid.secretHeader, signature: evPaid.signature }, secret));
assert.equal(evPaid.secretQuery, secret);
assert.equal(evPaid.ts, 'undefined'); // eventos da v2 só usam o esquema novo
assert.equal(evPaid.json.event, 'checkout.completed'); assert.ok(evPaid.json.id.startsWith('log_')); assert.equal(evPaid.json.devMode, true);
assert.equal(evPaid.json.data.checkout.id, ck.id); assert.equal(evPaid.json.data.checkout.status, 'PAID'); assert.equal(evPaid.json.data.checkout.amount, 19332);
assert.equal(evPaid.json.data.checkout.externalId, 'pedido-1'); assert.deepEqual(evPaid.json.data.checkout.metadata, { pedido: 1 });
assert.deepEqual(evPaid.json.data.payerInformation.utms, { source: 'instagram', medium: null, campaign: 'black-friday', term: null, content: null });
assert.equal(evPaid.json.data.payerInformation.method, 'PIX');
assert.equal(evPaid.json.data.customer.taxId, '65.***.139/0001-**');
console.log('✔ v2 checkout: create (dedupe por externalId), página /pay com itens, cupom, dados do cliente e UTM, pagamento, webhook checkout.completed');

const ref = await sp2.checkouts.refund(ck.id, 'Cliente desistiu');
assert.ok(ref.id.startsWith('tran_')); assert.equal(ref.status, 'COMPLETE'); assert.equal(ref.amount, 19332); assert.equal(ref.originalId, ck.id);
assert.equal((await sp2.checkouts.get({ id: ck.id })).status, 'REFUNDED');
assert.equal((await sp.pix.get(ckChargeId)).status, 'REFUNDED');
await errv2(400, /^Esta cobrança já foi reembolsada\.$/, 'POST', '/v2/checkouts/refund', { id: ckChargeId });
await errv2(400, /^Esta cobrança já foi reembolsada\.$/, 'POST', '/v2/checkouts/refund', { id: ck.id });
await errv2(400, /^Cobrança não encontrada\.$/, 'POST', '/v2/checkouts/refund', { id: 'pix_char_naoexiste' });
await errv2(400, /Identificador inválido/, 'POST', '/v2/checkouts/refund', { id: 'xyz_1' });
await waitEvents(2);
const evRef = v2Events()[1].json;
assert.equal(evRef.event, 'checkout.refunded'); assert.equal(evRef.data.reason, 'Cliente desistiu'); assert.equal(evRef.data.checkout.status, 'REFUNDED');
console.log('✔ v2 checkout: refund (teste marca REFUNDED) + webhook checkout.refunded');

// boleto pelo checkout, com cliente cadastrado
const ckBol = await sp2.checkouts.create({ items: [{ id: caneca.id, quantity: 1 }], methods: ['BOLETO'], customerId: maria.id, interest: { value: 100 }, fine: { value: 200, type: 'PERCENTAGE' } });
const pageBol = await fetch(`${B}/pay/${ckBol.id}`).then(r => r.text());
assert.ok(!pageBol.includes('Seus dados') && !pageBol.includes('Cupom de desconto')); // cliente completo e sem cupons
const stBol = await fetch(`${B}/pay/${ckBol.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO' }) }).then(r => r.json());
assert.ok(stBol.data.url.startsWith('/pay/bole_'), JSON.stringify(stBol));
const bolCharge = await sp.boletos.get(stBol.data.chargeId);
assert.ok(isValidBarcode(bolCharge.boleto!.barcode)); assert.equal(bolCharge.customer!.taxId, '52998224725');
await sp.boletos.simulatePayment(bolCharge.id);
await errv2(400, /^Método de pagamento não suportado para reembolso\.$/, 'POST', '/v2/checkouts/refund', { id: ckBol.id });
await waitEvents(3);
assert.equal(v2Events()[2].json.data.payerInformation.method, 'BOLETO');
console.log('✔ v2 checkout com boleto (juros e multa) e cliente cadastrado; boleto sem reembolso');

// cupom de 100%
const ckFree = await sp2.checkouts.create({ items: [{ id: caneca.id, quantity: 1 }], coupons: ['GRATIS'] });
const stFree = await fetch(`${B}/pay/${ckFree.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX', coupon: 'gratis', customer: { name: 'Leo Lima', email: 'leo@x.com', taxId: '52998224725' } }) }).then(r => r.json());
assert.ok(stFree.data.url.includes('redeemed=1'));
assert.equal((await sp2.checkouts.get({ id: ckFree.id })).status, 'REDEEMED');
assert.ok((await fetch(B + stFree.data.url).then(r => r.text())).includes('Pedido confirmado'));
await waitEvents(4);
assert.equal(v2Events()[3].json.data.checkout.status, 'REDEEMED'); assert.equal(v2Events()[3].json.data.checkout.amount, 0);
console.log('✔ v2 cupom de 100% fecha o checkout como REDEEMED');

// boleto a partir de R$ 10,00 também depois do cupom
const balinha = await sp2.products.create({ externalId: 'balinha', name: 'Balinha', price: 999 });
await errv2(400, /Boleto a partir de R\$ 10,00/, 'POST', '/v2/checkouts/create', { items: [{ id: balinha.id, quantity: 1 }], methods: ['PIX', 'BOLETO'] });
await errv2(400, /Boleto a partir de R\$ 10,00/, 'POST', '/v2/payment-links/create', { items: [{ id: balinha.id, quantity: 1 }], methods: ['BOLETO'] });
assert.ok((await sp2.checkouts.create({ items: [{ id: balinha.id, quantity: 1 }] })).id); // só Pix: R$ 9,99 vale
await sp2.coupons.create({ code: 'MENOS30', discountKind: 'FIXED', discount: 3000, maxRedeems: -1 });
const ckMix = await sp2.checkouts.create({ items: [{ id: caneca.id, quantity: 1 }], methods: ['PIX', 'BOLETO'], coupons: ['MENOS30'] });
const pageMix = await fetch(`${B}/pay/${ckMix.id}`).then(r => r.text());
assert.ok(pageMix.includes('Boleto a partir de R$ 10,00') && pageMix.includes('boletoMin=1000'));
const qMix = await fetch(`${B}/pay/${ckMix.id}/quote?coupon=menos30`).then(r => r.json());
assert.deepEqual(qMix.data, { subtotal: 3500, discount: 3000, total: 500, coupon: 'MENOS30', boletoAvailable: false }); // R$ 5,00: boleto some
assert.equal((await fetch(`${B}/pay/${ckMix.id}/quote`).then(r => r.json())).data.boletoAvailable, true);
const stMixBol = await fetch(`${B}/pay/${ckMix.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO', coupon: 'MENOS30', customer: { name: 'Rui Lima', email: 'rui@x.com', taxId: '52998224725' } }) }).then(r => r.json());
assert.equal(stMixBol.error, 'Boleto a partir de R$ 10,00.');
const stMixPix = await fetch(`${B}/pay/${ckMix.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'PIX', coupon: 'MENOS30', customer: { name: 'Rui Lima', email: 'rui@x.com', taxId: '52998224725' } }) }).then(r => r.json());
assert.equal((await sp.pix.get(stMixPix.data.chargeId)).amount, 500); // com Pix o cupom vale
const ckOnlyBol = await sp2.checkouts.create({ items: [{ id: caneca.id, quantity: 1 }], methods: ['BOLETO'], coupons: ['MENOS30'] });
assert.equal((await fetch(`${B}/pay/${ckOnlyBol.id}/quote?coupon=menos30`).then(r => r.json())).error, 'Boleto a partir de R$ 10,00. Com este cupom o valor fica abaixo disso.');
console.log('✔ v2 boleto a partir de R$ 10,00: checkout, link, cupom esconde o boleto (Pix segue), checkout só boleto recusa o cupom');

// ---------- links de pagamento ----------
await errv2(400, /cannot pass a customer/, 'POST', '/v2/payment-links/create', { items: [{ id: caneca.id, quantity: 1 }], customerId: maria.id });
const link = await sp2.paymentLinks.create({ items: [{ id: 'caneca', quantity: 1 }], externalId: 'campanha-1', coupons: ['NATAL20'] });
assert.equal(link.frequency, 'MULTIPLE_PAYMENTS'); assert.equal(link.status, 'ACTIVE');
assert.equal((await sp2.paymentLinks.create({ items: [{ id: camiseta.id }], externalId: 'campanha-1' })).id, link.id);
await errv2(400, /Billing not found/, 'GET', `/v2/checkouts/get?id=${link.id}`);
const payLink = async (body: unknown) => fetch(`${B}/pay/${link.id}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const l1 = await payLink({ method: 'PIX', coupon: 'NATAL20', customer: { name: 'Bia Costa', email: 'bia@x.com', taxId: '52998224725' } });
const l2 = await payLink({ method: 'PIX', skipCustomer: true });
assert.ok(l1.data && l2.data, JSON.stringify([l1, l2]));
assert.equal((await sp.pix.get(l1.data.chargeId)).amount, 1500);
assert.equal((await sp.pix.get(l2.data.chargeId)).customer, null);
await sp.pix.simulatePayment(l1.data.chargeId); await sp.pix.simulatePayment(l2.data.chargeId);
const linkNow = await sp2.paymentLinks.get({ externalId: 'campanha-1' });
assert.equal(linkNow.status, 'ACTIVE'); assert.equal(linkNow.paidAmount, null);
assert.ok((await fetch(`${B}/pay/${link.id}`).then(r => r.text())).includes('Cupom de desconto')); // continua aceitando
await errv2(400, /publicId da cobrança individual/, 'POST', '/v2/payment-links/refund', { id: link.id });
await errv2(400, /payment-links\/refund/, 'POST', '/v2/checkouts/refund', { id: l1.data.chargeId });
const lref = await sp2.paymentLinks.refund(l1.data.chargeId, 'duplicado');
assert.equal(lref.originalId, l1.data.chargeId); assert.equal(lref.amount, 1500);
assert.equal((await sp2.paymentLinks.list()).data.length, 1);
await waitEvents(7);
const linkEvents = v2Events().slice(4).map(e => e.json);
assert.deepEqual(linkEvents.map(e => e.event), ['checkout.completed', 'checkout.completed', 'checkout.refunded']);
assert.ok(linkEvents.every(e => e.data.checkout.frequency === 'MULTIPLE_PAYMENTS' && e.data.checkout.status === 'ACTIVE'));
assert.equal(linkEvents[0].data.payment.id, l1.data.chargeId);
console.log('✔ v2 links de pagamento: vários clientes pagam o mesmo link, cupom, refund por pagamento');

// ---------- checkout transparente ----------
const tx = await sp2.transparents.create({ method: 'PIX', data: {
  amount: 10000, description: 'Pedido 123', externalId: 'tx-1', coupon: 'BEMVINDO10', metadata: { pedidoId: 'tx-1' },
  customer: { name: 'Carlos Dias', taxId: '529.982.247-25', email: 'carlos@x.com' }, utm: { source: 'newsletter', medium: 'email' },
} });
assert.ok(tx.id.startsWith('pix_char_')); assert.equal(tx.status, 'PENDING'); assert.equal(tx.amount, 9000); assert.equal(tx.platformFee, 49);
assert.ok(isValidBrCode(tx.brCode!) && tx.brCodeBase64!.startsWith('data:image/png;base64,')); assert.equal(tx.customerId, maria.id);
assert.equal((await sp2.transparents.create({ method: 'PIX', data: { amount: 10000, externalId: 'tx-1' } })).id, tx.id); // pendente: devolve a mesma
assert.equal((await sp2.transparents.check(tx.id)).status, 'PENDING');
await errv2(400, /CARD not available yet/, 'POST', '/v2/transparents/create', { method: 'CARD', data: { amount: 1000 } });
await errv2(400, /expiresIn must be at least 300/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, expiresIn: 60 } });
await errv2(400, /Invalid taxId/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, customer: { name: 'X', taxId: '1' } } });
await errv2(400, /ensureSameTaxId requires/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, ensureSameTaxId: true } });
await errv2(400, /Split/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, splits: [{ subAccountId: 'sacc_1', amount: 10 }] } });
await errv2(400, /cannot make a transparent charge free/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, coupon: 'GRATIS' } });
await errv2(400, /Could not find coupon XYZ/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, coupon: 'XYZ' } });
await errv2(422, /data/, 'POST', '/v2/transparents/create', { method: 'PIX' });
assert.equal((await sp2.transparents.simulatePayment(tx.id)).status, 'PAID');
await errv2(400, /Pix QR Code not found/, 'POST', `/v2/transparents/simulate-payment?id=${tx.id}`);
assert.equal((await sp2.coupons.get('BEMVINDO10')).redeemsCount, 2);
await waitEvents(8);
const evTx = v2Events()[7].json;
assert.equal(evTx.event, 'transparent.completed'); assert.equal(evTx.data.transparent.id, tx.id); assert.equal(evTx.data.transparent.status, 'PAID');
assert.deepEqual(evTx.data.transparent.metadata, { pedidoId: 'tx-1' }); assert.equal(evTx.data.payerInformation.utms.source, 'newsletter');
const txRef = await sp2.transparents.refund(tx.id, 'pagou em dobro');
assert.equal(txRef.originalId, tx.id); assert.equal((await sp2.transparents.get(tx.id)).status, 'REFUNDED');
await errv2(400, /checkouts\/refund ou \/v2\/payment-links\/refund/, 'POST', '/v2/transparents/refund', { id: l2.data.chargeId });
await waitEvents(9);
assert.equal(v2Events()[8].json.event, 'transparent.refunded'); assert.equal(v2Events()[8].json.data.reason, 'pagou em dobro');

const due2 = addMonths(todaySP(), 1);
const txb = await sp2.transparents.create({ method: 'BOLETO', data: {
  amount: 5000, dueDate: due2, description: 'Fatura', externalId: 'fatura-1',
  customer: { name: 'Mariana Costa', taxId: '65822139000166' }, interest: { value: 100 }, fine: { value: 1000, type: 'FIXED' },
} });
assert.ok(txb.id.startsWith('bole_')); assert.equal(txb.method, 'BOLETO'); assert.equal(txb.dueDate, due2); assert.equal(txb.platformFee, 525);
assert.match(txb.barCode!, /^\d{44}$/); assert.match(txb.identificationNumber!, /^\d{47}$/); assert.ok(isValidBarcode(txb.barCode!));
assert.ok(txb.url.endsWith(`/pay/${txb.id}`) && isValidBrCode(txb.brCode!)); assert.deepEqual(txb.fine, { value: 1000, type: 'FIXED' });
const txb2 = await sp2.transparents.create({ method: 'BOLETO', data: { amount: 1000, customer: { name: 'Mariana Costa', taxId: '65822139000166' } } });
assert.ok(txb2.dueDate! > todaySP()); // padrão: 3 dias úteis
await errv2(400, /Boleto a partir de R\$ 10,00/, 'POST', '/v2/transparents/create', { method: 'BOLETO', data: { amount: 999, customer: { name: 'M', taxId: '65822139000166' } } });
await errv2(400, /Boleto a partir de R\$ 10,00/, 'POST', '/v2/transparents/create', { method: 'BOLETO', data: { amount: 3500, coupon: 'MENOS30', customer: { name: 'M', taxId: '65822139000166' } } }); // R$ 35 − R$ 30
await errv2(400, /dueDate cannot be in the past/, 'POST', '/v2/transparents/create', { method: 'BOLETO', data: { amount: 1000, dueDate: '2020-01-01', customer: { name: 'M', taxId: '65822139000166' } } });
await errv2(400, /requires customer/, 'POST', '/v2/transparents/create', { method: 'BOLETO', data: { amount: 1000 } });
await errv2(400, /Identificador inválido/, 'POST', '/v2/transparents/refund', { id: txb.id });
await errv2(400, /Pix QR Code not found/, 'GET', `/v2/transparents/check?id=${txb.id}`);
assert.deepEqual((await sp2.transparents.list({ method: 'BOLETO' })).data.map(x => x.id).sort(), [txb.id, txb2.id].sort());
assert.equal((await sp2.transparents.list({ externalId: 'tx-1' })).data[0].id, tx.id);
assert.equal((await sp2.transparents.list()).data.length, 3); // só cobranças do checkout transparente
// limite de usos do cupom
await sp2.transparents.create({ method: 'PIX', data: { amount: 1000, coupon: 'UMAVEZ' } }).then(t => sp2.transparents.simulatePayment(t.id));
await errv2(400, /Coupon usage limit reached/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 1000, coupon: 'UMAVEZ' } });
await sp2.coupons.toggle('NATAL20');
await errv2(400, /Coupon is not active/, 'POST', '/v2/transparents/create', { method: 'PIX', data: { amount: 5000, coupon: 'NATAL20' } });
console.log('✔ v2 checkout transparente: Pix e boleto, cupom, externalId, check, simulate-payment, refund, list');

// ---------- permissões ----------
assert.deepEqual(parsePermissions('customer:read, PRODUCT:CREATE'), ['CUSTOMER:READ', 'PRODUCT:CREATE']);
assert.throws(() => parsePermissions(['NADA:X']), /Permissões desconhecidas/);
const readKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'test', hash: hashKey(readKey), prefix: '', permissions: ['CUSTOMER:READ'] });
assert.equal((await okv2('GET', '/v2/customers/list', undefined, readKey)).length, 2);
await errv2(401, /^Insufficient permissions$/, 'POST', '/v2/products/create', { externalId: 'p', name: 'p', price: 100 }, readKey);
await errv2(401, /^Insufficient permissions$/, 'POST', '/v2/transparents/refund', { id: tx.id }, readKey);
const v1Denied = await fetch(`${B}/v1/pix/charges`, { headers: { Authorization: `Bearer ${readKey}` } });
assert.equal(v1Denied.status, 401);
const liveKey = generateApiKey('live');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'live', hash: hashKey(liveKey), prefix: '' });
await errv2(400, /only available in dev mode/, 'POST', `/v2/transparents/simulate-payment?id=${tx.id}`, undefined, liveKey);
assert.equal((await okv2('GET', '/v2/products/list', undefined, liveKey)).length, 0); // ambientes separados
console.log('✔ v2 permissões por chave (401 Insufficient permissions) e ambientes teste/produção separados');

// ---------- limite de requisições ----------
const busyId = newId('mer');
await store.createMerchant({ id: busyId, name: 'Busy', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const busyKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId: busyId, mode: 'test', hash: hashKey(busyKey), prefix: '' });
const burst = await Promise.all(Array.from({ length: 120 }, () => fetch('http://localhost:4012/v2/coupons/list', { headers: { Authorization: `Bearer ${busyKey}` } })
  .then(async r => ({ status: r.status, body: await r.json(), headers: r.headers }))));
assert.equal(burst[0].headers.get('ratelimit-limit'), '100');
const limited = burst.filter(r => r.status === 429);
assert.ok(limited.length >= 1, 'esperava 429');
assert.equal(limited[0].body.error, 'Too many requests'); assert.equal(limited[0].headers.get('ratelimit-remaining'), '0');
console.log(`✔ v2 limite: 100 req/s por lojista (${limited.length} de 120 recusadas com 429)`);

// ---------- reembolso: saldo e taxa ----------
const shopId = newId('mer');
await store.createMerchant({ id: shopId, name: 'Loja Reembolso', webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier: 'developer' }); // faixa developer: Pix R$ 0,25
const shopKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId: shopId, mode: 'test', hash: hashKey(shopKey), prefix: '' });
const shop = new MariaPay(shopKey, { baseUrl: B }).v2;
const paidTx = async (amount: number) => { const t = await shop.transparents.create({ method: 'PIX', data: { amount } }); await shop.transparents.simulatePayment(t.id); return t.id; };
const shopBal = () => new MariaPay(shopKey, { baseUrl: B }).balance();
const r1 = await paidTx(1000);
assert.equal((await shopBal()).net, 975);
await errv2(400, /^Saldo insuficiente para realizar o reembolso\.$/, 'POST', '/v2/transparents/refund', { id: r1 }, shopKey);
assert.equal((await shop.transparents.get(r1)).status, 'PAID');
await paidTx(5000);
assert.equal((await shopBal()).net, 975 + 4975);
const rr = await shop.transparents.refund(r1);
assert.deepEqual(Object.keys(rr).sort(), ['amount', 'createdAt', 'id', 'originalId', 'reason', 'status']);
assert.ok(rr.id.startsWith('tran_')); assert.equal(rr.status, 'COMPLETE'); assert.equal(rr.amount, 1000); assert.equal(rr.reason, null); assert.equal(rr.originalId, r1);
let sb = await shopBal();
assert.deepEqual([sb.gross, sb.fees, sb.refunded, sb.refundedCount, sb.net], [6000, 50, 1000, 1, 6000 - 50 - 1000]); // a taxa do Pix reembolsado não volta
await errv2(400, /^Esta cobrança já foi reembolsada\.$/, 'POST', '/v2/transparents/refund', { id: r1 }, shopKey);
await errv2(400, /^Cobrança não encontrada\.$/, 'POST', '/v2/transparents/refund', { id: 'pix_char_nao' }, shopKey);
process.env.REFUND_RETURNS_FEE = 'true';
const r3 = await paidTx(2000);
await shop.transparents.refund(r3);
delete process.env.REFUND_RETURNS_FEE;
sb = await shopBal();
assert.deepEqual([sb.gross, sb.fees, sb.refunded, sb.net], [8000, 50, 3000, 8000 - 50 - 3000]); // com REFUND_RETURNS_FEE=true a taxa voltou
assert.equal(sb.net, 4950);
console.log('✔ Reembolso: valor total, sai do saldo, taxa não volta (REFUND_RETURNS_FEE vira a chave), saldo insuficiente e repetido recusados');

// ---------- webhooks da v2 (CRUD + secret + assinatura) ----------
const whSecret = 'f72179170ec5a0c845c0fcd18457e241006d09363b2d2a7d296d7bffbcd027c4';
await errv2(400, /^Webhook secret must be at least 32 characters long$/, 'POST', '/v2/webhooks/create', { name: 'x', endpoint: 'http://localhost:4011/reg', secret: 'curto', events: ['checkout.completed'] });
await errv2(422, /events/, 'POST', '/v2/webhooks/create', { name: 'x', endpoint: 'http://localhost:4011/reg', secret: whSecret, events: ['nao.existe'] });
const wh = await sp2.webhooks.create({ name: 'Pagamentos da loja', endpoint: 'http://localhost:4011/reg', secret: whSecret, events: ['transparent.completed', 'transparent.refunded', 'checkout.completed'] });
assert.ok(wh.id.startsWith('webh_dev_')); assert.equal(wh.v2, true); assert.equal(wh.devMode, true); assert.equal(wh.secret, undefined);
assert.deepEqual(Object.keys(wh).sort(), ['createdAt', 'devMode', 'endpoint', 'events', 'id', 'name', 'updatedAt', 'v2']);
await errv2(400, /^A webhook with this configuration already exists$/, 'POST', '/v2/webhooks/create', { name: 'y', endpoint: 'http://localhost:4011/reg', secret: whSecret, events: ['checkout.completed', 'transparent.refunded', 'transparent.completed'] });
const whGen = await sp2.webhooks.create({ name: 'Saques', endpoint: 'http://localhost:4011/outro', events: ['payout.completed'] });
assert.match(whGen.secret!, /^[A-Za-z0-9]{64}$/); // gerado pela Dona Maria Pay, só nesta resposta
assert.equal((await sp2.webhooks.get(whGen.id)).secret, undefined);
assert.equal((await sp2.webhooks.list()).data.length, 2);
assert.deepEqual((await sp2.webhooks.list({ search: 'pagamentos' })).data.map(w => w.id), [wh.id]);
const del = await call('POST', `/v2/webhooks/delete?id=${whGen.id}`);
assert.equal(del.status, 200); assert.deepEqual(del.body, { success: true, error: null });
await errv2(400, /^Webhook not found$/, 'GET', `/v2/webhooks/get?id=${whGen.id}`);
await errv2(400, /^Webhook not found$/, 'POST', `/v2/webhooks/delete?id=${whGen.id}`);
assert.equal((await sp2.webhooks.list()).data.length, 1);
await errv2(401, /^Insufficient permissions$/, 'POST', '/v2/webhooks/create', { name: 'x', endpoint: 'http://localhost:4011/reg', secret: whSecret, events: ['checkout.completed'] }, readKey);
assert.equal((await okv2('GET', '/v2/webhooks/list', undefined, liveKey)).length, 0); // webhook de teste não aparece em produção

// URL: só HTTPS e endereço público (servidor sem allowInsecureWebhooks)
const strict = async (endpoint: string) => {
  const r = await fetch('http://localhost:4013/v2/webhooks/create', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testKey}` }, body: JSON.stringify({ name: 'p', endpoint, secret: whSecret, events: ['checkout.refunded'] }) });
  return { status: r.status, body: await r.json() as any };
};
assert.equal((await strict('http://loja.exemplo/webhook')).body.error, 'URL validation failed: Webhook URL must use HTTPS protocol');
for (const u of ['https://localhost/w', 'https://127.0.0.1/w', 'https://10.0.0.5/w', 'https://[::1]/w', 'https://169.254.169.254/latest'])
  assert.equal((await strict(u)).body.error, 'URL validation failed: Webhook URL cannot point to a private or reserved IP address', u);
assert.equal((await strict('https://nao-existe.invalid/w')).body.error, 'URL validation failed: Webhook URL hostname could not be resolved');
const pub = await strict('https://93.184.216.34/webhooks/mariapay');
assert.equal(pub.status, 200, JSON.stringify(pub.body)); assert.ok(pub.body.data.id.startsWith('webh_dev_'));
await call('POST', `/v2/webhooks/delete?id=${pub.body.data.id}`);
const v1Strict = await fetch('http://localhost:4013/v1/merchant/webhook', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testKey}` }, body: JSON.stringify({ url: 'http://loja.exemplo/hook' }) });
assert.equal(v1Strict.status, 400); assert.match(((await v1Strict.json()) as any).error, /HTTPS/);

// entrega: secret na URL e no header, assinatura com a chave pública, retentativas (401 não repete, 410 desativa)
setWebhookRetrySchedule([0, 30, 30, 30]);
const mk = (path: string) => sp2.webhooks.create({ name: path, endpoint: `http://localhost:4011${path}`, secret: whSecret + path, events: ['transparent.completed'] });
const [w401, w500, w410] = [await mk('/h401'), await mk('/h500'), await mk('/h410')];
const before = hits.length;
const t1 = await sp2.transparents.create({ method: 'PIX', data: { amount: 2500, externalId: 'wh-1' } });
await sp2.transparents.simulatePayment(t1.id);
for (let i = 0; i < 40 && hitsOn('/h500').length < 4; i++) await new Promise(r => setTimeout(r, 25));
await new Promise(r => setTimeout(r, 150));
const reg = hitsOn('/reg');
assert.equal(reg.length, 1);
const regEv = JSON.parse(reg[0].body);
assert.equal(regEv.event, 'transparent.completed'); assert.equal(regEv.apiVersion, 2); assert.equal(regEv.devMode, true); assert.ok(regEv.id.startsWith('log_'));
assert.deepEqual(Object.keys(regEv).sort(), ['apiVersion', 'data', 'devMode', 'event', 'id']);
assert.equal(reg[0].secretHeader, whSecret); assert.equal(reg[0].secretQuery, whSecret);
assert.equal(reg[0].signature, createHmac('sha256', MARIAPAY_WEBHOOK_PUBLIC_KEY).update(reg[0].body).digest('base64'));
assert.ok(MariaPay.verifyWebhook(reg[0].body, { secret: reg[0].secretHeader, signature: reg[0].signature }, whSecret));
assert.ok(MariaPay.verifyWebhookSignature(Buffer.from(reg[0].body), reg[0].signature));
assert.ok(!MariaPay.verifyWebhook(reg[0].body.replace('2500', '9999'), { secret: reg[0].secretHeader, signature: reg[0].signature }, whSecret));
assert.ok(!MariaPay.verifyWebhook(reg[0].body, { secret: 'z'.repeat(64), signature: reg[0].signature }, whSecret));
assert.equal(reg[0].ts, 'undefined');
assert.equal(hitsOn('/h401').length, 1);           // 401: não tenta de novo
const h500 = hitsOn('/h500');
assert.equal(h500.length, 4);                       // 5xx: 4 tentativas, sempre com o mesmo id
assert.equal(new Set(h500.map(h => JSON.parse(h.body).id)).size, 1);
assert.equal(hitsOn('/h410').length, 1);           // 410: desativa
assert.ok(store.webhooks.rows.get(w410.id)!.disabledAt);
assert.ok(hits.slice(before).every(h => h.path !== '/outro')); // excluído / outro evento: não recebe
const t2 = await sp2.transparents.create({ method: 'PIX', data: { amount: 2600 } });
await sp2.transparents.simulatePayment(t2.id);
await new Promise(r => setTimeout(r, 200));
assert.equal(hitsOn('/h410').length, 1); assert.equal(hitsOn('/reg').length, 2);
await sp2.webhooks.delete(w401.id); await sp2.webhooks.delete(w500.id);
setWebhookRetrySchedule([0, 5_000, 30_000, 120_000]);
console.log('✔ v2 webhooks: create/list/get/delete, HTTPS público, secret (URL + header), X-Webhook-Signature, 401 sem retentativa, 410 desativa');

// ---------- docs ----------
const docs2 = await fetch(`${B}/docs`).then(r => r.text());
for (const r of ['/v2/products/create', '/v2/customers/create', '/v2/coupons/create', '/v2/checkouts/create', '/v2/payment-links/create', '/v2/transparents/create', 'checkout.completed', 'Insufficient permissions',
  '/v2/webhooks/create', '/v2/webhooks/list', '/v2/webhooks/get', '/v2/webhooks/delete', 'X-Webhook-Signature', 'X-Webhook-Secret', 'webhookSecret', MARIAPAY_WEBHOOK_PUBLIC_KEY,
  'hmac.compare_digest', 'subtle.ConstantTimeCompare', 'crypto.timingSafeEqual', 'Saldo insuficiente para realizar o reembolso.', 'Esta cobrança já foi reembolsada.', 'REFUND_RETURNS_FEE'])
  assert.ok(docs2.includes(r), r);
console.log('✔ /docs com a seção v2\n\n🎯 Todos os testes passaram');

api.close(); apiLimited.close(); apiStrict.close(); hook.close();
process.exit(0);
