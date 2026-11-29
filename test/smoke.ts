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
import { SniperPay } from '../sdk/index.js';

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
assert.equal(FEES.pix, 81); assert.equal(FEES.boleto, 255);
console.log('✔ Unidades: BR Code, boleto FEBRABAN, CPF/CNPJ, taxas');

// ---------- servidor ----------
const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const testKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'test', hash: hashKey(testKey), prefix: '' });
const api = serve({ fetch: createApp(store).fetch, port: 4010 });

const events: { body: string; ts: string; sig: string }[] = [];
const hook = createServer((req, res) => {
  let body = ''; req.on('data', d => (body += d));
  req.on('end', () => { events.push({ body, ts: String(req.headers['x-sniperpay-timestamp']), sig: String(req.headers['x-sniperpay-signature']) }); res.end('ok'); });
}).listen(4011);

const sp = new SniperPay(testKey, { baseUrl: 'http://localhost:4010' });
await assert.rejects(new SniperPay('sp_test_errada', { baseUrl: 'http://localhost:4010' }).pix.list(), /API key inválida/);
const { secret } = await sp.webhooks.setUrl('http://localhost:4011/hook');

// taxas
const fees = await sp.fees();
assert.equal(fees.find(f => f.method === 'boleto')!.fee, 255);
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
assert.equal(charge.status, 'PENDING'); assert.equal(charge.fee, 81); assert.equal(charge.netAmount, 919);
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
assert.equal(bol.kind, 'boleto'); assert.equal(bol.fee, 255);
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
await assert.rejects(sp.boletos.createCarne({ totalAmount: 1000, installments: 12, firstDueDate: due, description: 'x', customer }), /R\$ 5,00/);
await sp.boletos.simulatePayment(car.parcels[0].id);
const car2 = await sp.boletos.getCarne(car.carnetId);
assert.equal(car2.paidInstallments, 1);
assert.equal(car2.parcels[0].boleto!.installment, 1);
console.log('✔ Carnê 12x criado; parcela 1 paga');

// saldo
const bal = await sp.balance();
assert.equal(bal.paidCount, 2);
assert.equal(bal.gross, 1000 + 10000);
assert.equal(bal.fees, 81 + 255);
assert.equal(bal.net, 11000 - 336);
console.log(`✔ Saldo: bruto R$ ${bal.gross / 100} · taxas R$ ${bal.fees / 100} · líquido R$ ${bal.net / 100}`);

// webhooks
await new Promise(r => setTimeout(r, 300));
assert.equal(events.length, 2);
for (const e of events) assert.ok(SniperPay.verifyWebhook(e.body, { timestamp: e.ts, signature: e.sig }, secret));
assert.deepEqual(events.map(e => JSON.parse(e.body).data.kind).sort(), ['boleto', 'pix']);
console.log('✔ Webhooks assinados (pix e boleto)');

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
assert.ok(docs.includes('R$\u00a00,81') && docs.includes('R$\u00a02,55') && !/desconto|abacate/i.test(docs));
console.log('✔ Checkout Pix e boleto com a logo · /docs com taxas reais');

// cancelamento
const c2 = await sp.pix.create({ amount: 500 });
assert.equal((await sp.pix.cancel(c2.id)).status, 'CANCELLED');
assert.equal((await sp.boletos.cancel(bol.id)).status, 'CANCELLED');
await assert.rejects(sp.boletos.get(charge.id), /não encontrada/); // Pix não aparece como boleto
console.log('✔ Cancelamentos\n\n🎯 Todos os testes passaram');

api.close(); hook.close();
process.exit(0);
