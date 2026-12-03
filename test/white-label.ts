// Marca branca: com PUT /v1/merchant/brand o pagador não vê a marca da plataforma em /pay/* (v1 e checkout v2)
// e o nome do lojista vai no QR Pix (com a chave Pix do próprio lojista).
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = 'adm_' + 'x'.repeat(40);
process.env.PIX_MERCHANT_NAME = 'VERTAL COMPANY';
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');

const app = createApp(new MemoryStore(), { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });
const call = async (method: string, path: string, key: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};
const field59 = (br: string) => { let i = 0; while (i < br.length - 4) { const t = br.slice(i, i + 2), l = Number(br.slice(i + 2, i + 4)); if (t === '59') return br.slice(i + 4, i + 4 + l); i += 4 + l; } return null; };

const m = await call('POST', '/admin/merchants', process.env.ADMIN_TOKEN!, { name: 'Loja Teste', live: false });
assert.equal(m.status, 201);
const key = m.json.data.apiKeys.test as string;
await call('POST', '/v1/pix/keys', key, {});

// sem marca branca: segue como antes
let ch = await call('POST', '/v1/pix/charges', key, { amount: 1000, description: 'Pedido 1' });
let html = await (await app.request(`/pay/${ch.json.data.id}`)).text();
assert.ok(html.includes('Dona Maria Pay'), 'sem marca branca a página mantém a marca da plataforma');

// validação
assert.equal((await call('PUT', '/v1/merchant/brand', key, { whiteLabel: true, logoUrl: 'http://x.com/a.png' })).status, 400, 'logo só HTTPS');

// liga marca branca
const put = await call('PUT', '/v1/merchant/brand', key, { whiteLabel: true, name: 'Splittpeças', logoUrl: 'https://splittpecas.lovable.app/logo.png' });
assert.equal(put.status, 200);
assert.deepEqual((await call('GET', '/v1/merchant/brand', key)).json.data, { whiteLabel: true, name: 'Splittpeças', logoUrl: 'https://splittpecas.lovable.app/logo.png' });

ch = await call('POST', '/v1/pix/charges', key, { amount: 1000, description: 'Pedido 2' });
assert.equal(field59(ch.json.data.brCode), 'SPLITTPECAS', 'nome do lojista no QR');
html = await (await app.request(`/pay/${ch.json.data.id}`)).text();
assert.ok(!/dona maria|maria pay|sniperpay|src="\/logo\.png"|favicon/i.test(html), 'página /pay sem marca da plataforma');
assert.ok(html.includes('Splittpeças') && html.includes('https://splittpecas.lovable.app/logo.png'), 'nome e logo do lojista');

// boleto (modo teste) também
const due = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
const bol = await call('POST', '/v1/boletos', key, { amount: 1000, dueDate: due, description: 'Pedido 3', customer: { name: 'Cliente', taxId: '65822139000166' } });
assert.equal(bol.status, 201);
html = await (await app.request(`/pay/${bol.json.data.id}`)).text();
assert.ok(!/dona maria|maria pay/i.test(html), 'boleto sem marca da plataforma');

// checkout v2 hospedado
const prod = await call('POST', '/v2/products/create', key, { externalId: 'p1', name: 'Peça', price: 1500 });
const v2 = await call('POST', '/v2/checkouts/create', key, { items: [{ id: prod.json.data.id, quantity: 1 }], methods: ['PIX'] });
assert.ok(v2.status === 200 || v2.status === 201, `checkout v2: ${v2.json.error}`);
{
  const id = v2.json.data.id as string;
  html = await (await app.request(`/pay/${id}`)).text();
  assert.ok(!/dona maria|maria pay/i.test(html), 'checkout v2 sem marca da plataforma');
  assert.ok(html.includes('Splittpeças'));
}
console.log('white-label: ok');
