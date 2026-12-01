// Lojista criado pela plataforma (Dona Maria Pix) com a própria chave Pix, de ponta a ponta no modo de teste:
// POST /admin/merchants -> chave sp_test_ do lojista -> webhook do lojista -> POST /v1/pix/keys -> cobrança Pix
// com a chave e o nome do lojista no QR -> pagamento simulado -> webhook charge.paid na URL do lojista (com ?biz=).
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

process.env.ADMIN_TOKEN = 'adm_' + 'x'.repeat(40);
process.env.PIX_MERCHANT_NAME = 'VERTAL COMPANY';
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { isValidBrCode } = await import('../src/brcode.js');
const { setWebhookRetrySchedule, signBody } = await import('../src/webhooks.js');
setWebhookRetrySchedule([0]);

const app = createApp(new MemoryStore(), { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });
const call = async (method: string, path: string, key: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};

// recebedor dos webhooks (o app da plataforma)
const hits: Array<{ url: string; body: string; secret: string | undefined; sig: string | undefined }> = [];
const hook = createServer((req, res) => {
  let b = '';
  req.on('data', c => (b += c));
  req.on('end', () => {
    hits.push({ url: req.url ?? '', body: b, secret: req.headers['x-webhook-secret'] as string, sig: req.headers['x-webhook-signature'] as string });
    res.end('ok');
  });
});
await new Promise<void>(r => hook.listen(0, '127.0.0.1', r));
const port = (hook.address() as AddressInfo).port;

// 1) admin errado: 403
assert.equal((await call('POST', '/admin/merchants', 'errado', { name: 'X' })).status, 403);

// 2) lojista novo, só modo de teste (live: false): nenhuma chave de produção é criada
const created = await call('POST', '/admin/merchants', process.env.ADMIN_TOKEN!, { name: 'Doces da Cida', live: false });
assert.equal(created.status, 201);
const keyA = created.json.data.apiKeys.test as string;
assert.match(keyA, /^sp_test_/);
assert.equal(created.json.data.apiKeys.live, undefined);

// 3) webhook do lojista com ?biz= (o app acha o negócio certo pela URL)
const wh = await call('PUT', '/v1/merchant/webhook', keyA, { url: `http://127.0.0.1:${port}/api/webhooks/pagamentos?biz=biz_cida` });
assert.equal(wh.status, 200);
const secretA = wh.json.data.secret as string;
assert.ok(secretA.length >= 32);

// 4) chave Pix do lojista: inválida é recusada; CPF válido entra
assert.equal((await call('POST', '/v1/pix/keys', keyA, { key: '123' })).status, 400);
const pk = await call('POST', '/v1/pix/keys', keyA, { key: '52998224725' });
assert.equal(pk.status, 201);
assert.equal(pk.json.data.type, 'cpf');
assert.equal((await call('GET', '/v1/pix/keys', keyA)).json.data[0].key, '52998224725');

// 5) cobrança Pix: QR com a chave e o nome do lojista (não os da plataforma)
const ch = await call('POST', '/v1/pix/charges', keyA, { amount: 1200, description: 'Pudim', metadata: { charge_id: 'chg_1' } });
assert.equal(ch.status, 201);
const br = ch.json.data.brCode as string;
assert.ok(isValidBrCode(br), 'BR Code com CRC válido');
assert.ok(br.includes('52998224725'), 'chave do lojista no QR');
assert.ok(br.includes('DOCES DA CIDA'), 'nome do lojista no QR');
assert.ok(!br.includes('teste@mariapay.dev') && !br.includes('VERTAL COMPANY'), 'nada da plataforma no QR');
assert.equal(ch.json.data.devMode, true);

// 6) outro lojista sem chave própria: continua como antes (chave e nome da plataforma no modo de teste)
const other = await call('POST', '/admin/merchants', process.env.ADMIN_TOKEN!, { name: 'Outra Loja', live: false });
const keyB = other.json.data.apiKeys.test as string;
const chB = await call('POST', '/v1/pix/charges', keyB, { amount: 500 });
assert.ok(chB.json.data.brCode.includes('teste@mariapay.dev') && chB.json.data.brCode.includes('VERTAL COMPANY'));
// lojista B não enxerga nem paga a cobrança do lojista A
assert.equal((await call('GET', `/v1/pix/charges/${ch.json.data.id}`, keyB)).status, 404);
assert.equal((await call('POST', `/v1/pix/charges/${ch.json.data.id}/simulate-payment`, keyB)).status, 404);

// 7) pagamento simulado: PAID e webhook charge.paid na URL do lojista A, com ?biz= preservado e o secret dele
const paid = await call('POST', `/v1/pix/charges/${ch.json.data.id}/simulate-payment`, keyA);
assert.equal(paid.json.data.status, 'PAID');
for (let i = 0; i < 50 && !hits.length; i++) await new Promise(r => setTimeout(r, 20));
assert.equal(hits.length, 1, 'um webhook entregue');
const u = new URL(hits[0].url, 'http://x');
assert.equal(u.pathname, '/api/webhooks/pagamentos');
assert.equal(u.searchParams.get('biz'), 'biz_cida');
assert.equal(u.searchParams.get('webhookSecret'), secretA);
assert.equal(hits[0].secret, secretA);
assert.equal(hits[0].sig, signBody(hits[0].body));
const evt = JSON.parse(hits[0].body);
assert.equal(evt.event, 'charge.paid');
assert.equal(evt.data.id, ch.json.data.id);
assert.equal(evt.data.metadata.charge_id, 'chg_1');

// 8) boleto de teste do lojista: o Pix embutido também vai para a chave dele
const due = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
const bol = await call('POST', '/v1/boletos', keyA, { amount: 1500, dueDate: due, description: 'Bolo', customer: { name: 'Ana Souza', taxId: '52998224725' } });
assert.equal(bol.status, 201);
assert.ok(bol.json.data.brCode.includes('52998224725') && bol.json.data.brCode.includes('DOCES DA CIDA'));

hook.close();
console.log('✔ Lojista da plataforma: merchant + chave sp_test_ + webhook com ?biz= + chave Pix própria no QR + pago + webhook do lojista certo');
process.exit(0);
