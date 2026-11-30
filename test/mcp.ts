// MCP: servidor remoto (/mcp), chave na URL, tools.json, /mcp/call, /llms.txt e o pacote stdio (mariapay-mcp).
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createApp } from '../src/app.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId } from '../src/ids.js';
import { MemoryStore } from '../src/store.js';
import { TOOLS } from '../packages/mcp/src/tools.js';
import { todaySP } from '../src/validate.js';

const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja MCP', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const addKey = async (mode: 'test' | 'live', permissions: string[] | null = null) => {
  const key = generateApiKey(mode);
  await store.createApiKey({ id: newId('key'), merchantId, mode, hash: hashKey(key), prefix: '', permissions } as any);
  return key;
};
const testKey = await addKey('test');
const liveKey = await addKey('live');
const readOnlyKey = await addKey('test', ['TRANSPARENT:READ']);

const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });
const BASE = 'http://mariapay.test';
const inMemoryFetch = (url: string | URL, init?: RequestInit) => app.fetch(new Request(url, init));

async function connect(key: string | null, path = '/mcp', a = app) {
  const client = new Client({ name: 'teste', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(BASE + path), {
    requestInit: key ? { headers: { Authorization: `Bearer ${key}` } } : undefined,
    fetch: async (url, init) => a.fetch(new Request(url, init)),
  });
  await client.connect(transport);
  return client;
}
const text = (r: any) => r.content.map((c: any) => c.text).join('');
const data = (r: any) => { assert.ok(!r.isError, text(r)); return JSON.parse(text(r)).data; };

// ---------- descoberta ----------
const mcp = await connect(testKey);
const { tools } = await mcp.listTools();
const names = tools.map(t => t.name);
assert.equal(tools.length, TOOLS.length, 'chave de teste com acesso total vê todas as ferramentas');
for (const n of ['create_pix_charge', 'simulate_pix_payment', 'refund_charge', 'create_boleto', 'create_carne', 'create_checkout', 'create_payment_link', 'create_webhook', 'get_balance', 'get_fee_table'])
  assert.ok(names.includes(n), n);
const byName = Object.fromEntries(tools.map(t => [t.name, t]));
assert.equal(byName.refund_charge.annotations?.destructiveHint, true);
assert.equal(byName.cancel_charge.annotations?.destructiveHint, true);
assert.equal(byName.get_charge.annotations?.readOnlyHint, true);
assert.equal(byName.create_pix_charge.inputSchema.type, 'object');
assert.deepEqual(byName.create_pix_charge.inputSchema.required, ['amount']);
console.log(`✔ MCP remoto: ${tools.length} ferramentas, anotações de leitura e destrutivas`);

// ---------- Pix: criar → simular → consultar → reembolsar ----------
const pix = data(await mcp.callTool({ name: 'create_pix_charge', arguments: { amount: 1990, description: 'Pedido MCP', externalId: 'mcp-1' } }));
assert.match(pix.id, /^pix_char_/);
assert.equal(pix.status, 'PENDING');
assert.ok(pix.brCode.startsWith('000201'));
assert.match(pix.brCodeBase64, /omitido/);
const paid = data(await mcp.callTool({ name: 'simulate_pix_payment', arguments: { id: pix.id } }));
assert.equal(paid.status, 'PAID');
assert.equal(data(await mcp.callTool({ name: 'get_charge', arguments: { id: pix.id } })).status, 'PAID');
assert.equal(data(await mcp.callTool({ name: 'check_pix_status', arguments: { id: pix.id } })).status, 'PAID');
// o reembolso sai do saldo (pago − taxas): uma venda maior antes deixa saldo para devolver o valor cheio
const funding = data(await mcp.callTool({ name: 'create_pix_charge', arguments: { amount: 20000 } }));
data(await mcp.callTool({ name: 'simulate_pix_payment', arguments: { id: funding.id } }));
const refund = data(await mcp.callTool({ name: 'refund_charge', arguments: { id: pix.id, reason: 'teste' } }));
assert.equal(refund.amount, 1990);
assert.equal(data(await mcp.callTool({ name: 'get_charge', arguments: { id: pix.id } })).status, 'REFUNDED');
const again = await mcp.callTool({ name: 'refund_charge', arguments: { id: pix.id } });
assert.ok(again.isError && /já foi reembolsada/.test(text(again)));
const bal = data(await mcp.callTool({ name: 'get_balance', arguments: {} }));
assert.equal(bal.refunded, 1990);
const list = JSON.parse(text(await mcp.callTool({ name: 'list_charges', arguments: { method: 'PIX', limit: 10 } })));
assert.ok(list.data.some((x: any) => x.id === pix.id) && 'pagination' in list);
console.log('✔ Pix por MCP: criar, simular, consultar, reembolsar, saldo e lista');

// erros de validação e da API voltam como isError
const badArgs = await mcp.callTool({ name: 'create_pix_charge', arguments: { amount: 50 } });
assert.ok(badArgs.isError);
const notFound = await mcp.callTool({ name: 'get_charge', arguments: { id: 'pix_char_naoexiste' } });
assert.ok(notFound.isError && /not found/i.test(text(notFound)));

// cancelar pendente
const pend = data(await mcp.callTool({ name: 'create_pix_charge', arguments: { amount: 500 } }));
assert.equal(data(await mcp.callTool({ name: 'cancel_charge', arguments: { id: pend.id } })).status, 'CANCELLED');

// boleto e carnê
const payer = { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@exemplo.com' };
const bol = data(await mcp.callTool({ name: 'create_boleto', arguments: { amount: 5000, customer: payer } }));
assert.equal(bol.method, 'BOLETO');
assert.ok(bol.identificationNumber);
const [y, m, dd] = todaySP().split('-').map(Number);
const firstDue = new Date(Date.UTC(y, m - 1, dd + 5)).toISOString().slice(0, 10);
const carne = data(await mcp.callTool({ name: 'create_carne', arguments: { description: 'Curso', customer: payer, totalAmount: 30000, installments: 3, firstDueDate: firstDue } }));
assert.equal(carne.parcels.length, 3);
assert.equal(data(await mcp.callTool({ name: 'get_carne', arguments: { carnetId: carne.carnetId } })).installments, 3);

// catálogo, checkout e link
const prod = data(await mcp.callTool({ name: 'create_product', arguments: { externalId: 'curso-1', name: 'Curso', price: 9900 } }));
const ck = data(await mcp.callTool({ name: 'create_checkout', arguments: { items: [{ id: prod.id, quantity: 1 }], methods: ['PIX'] } }));
assert.match(ck.id, /^bill_/);
assert.equal(data(await mcp.callTool({ name: 'get_checkout', arguments: { id: ck.id } })).id, ck.id);
const link = data(await mcp.callTool({ name: 'create_payment_link', arguments: { items: [{ id: prod.id }] } }));
assert.ok(link.url);
const cust = data(await mcp.callTool({ name: 'create_customer', arguments: { email: 'joao@exemplo.com', name: 'João' } }));
assert.equal(data(await mcp.callTool({ name: 'get_customer', arguments: { id: cust.id } })).id, cust.id);
const cpn = data(await mcp.callTool({ name: 'create_coupon', arguments: { code: 'MCP10', discountKind: 'PERCENTAGE', discount: 1000, maxRedeems: -1 } }));
assert.equal(data(await mcp.callTool({ name: 'toggle_coupon', arguments: { id: cpn.id } })).status, 'DISABLED');

// webhooks
const wh = data(await mcp.callTool({ name: 'create_webhook', arguments: { name: 'loja', endpoint: 'http://127.0.0.1:9/wh', events: ['transparent.completed'] } }));
assert.match(wh.id, /^webh_dev_/);
assert.ok(wh.secret);
assert.ok(JSON.parse(text(await mcp.callTool({ name: 'list_webhooks', arguments: {} }))).data.some((w: any) => w.id === wh.id));
assert.ok(!(await mcp.callTool({ name: 'delete_webhook', arguments: { id: wh.id } })).isError);
assert.equal(data(await mcp.callTool({ name: 'get_fee_table', arguments: {} }))[0].fee, 99);
console.log('✔ Boleto, carnê, cancelamento, produto, checkout, link, cliente, cupom, webhooks e taxas por MCP');

// ---------- recursos e prompts ----------
const { resources } = await mcp.listResources();
assert.deepEqual(resources.map(r => r.uri).sort(), ['mariapay://docs/guia', 'mariapay://docs/integracao', 'mariapay://fees', 'sniperpay://docs/guia', 'sniperpay://docs/integracao', 'sniperpay://fees']);
const oldFees = await mcp.readResource({ uri: 'sniperpay://fees' }) as any; // endereço antigo, mesmo conteúdo
assert.equal(oldFees.contents[0].uri, 'sniperpay://fees'); assert.equal(JSON.parse(oldFees.contents[0].text)[0].fee, 99);
const fees = await mcp.readResource({ uri: 'mariapay://fees' });
assert.equal(JSON.parse((fees.contents[0] as any).text)[0].fee, 99);
assert.match((await mcp.readResource({ uri: 'mariapay://docs/guia' }) as any).contents[0].text, /transparents\/create/);
const { prompts } = await mcp.listPrompts();
assert.deepEqual(prompts.map(p => p.name).sort(), ['criar_cobranca_pix', 'integrar_mariapay', 'resumo_recebimentos']);
const pr = await mcp.getPrompt({ name: 'criar_cobranca_pix', arguments: { valor: '19,90' } });
assert.match((pr.messages[0].content as any).text, /create_pix_charge/);
await mcp.close();
console.log('✔ Recursos (guia, integração, taxas) e prompts');

// ---------- autenticação, modo, permissões ----------
const post = (path: string, headers: Record<string, string> = {}, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) =>
  inMemoryFetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
let r = await post('/mcp');
assert.equal(r.status, 401);
assert.match(r.headers.get('WWW-Authenticate') ?? '', /Bearer/);
r = await post('/mcp', { Authorization: 'Bearer sp_test_invalida' });
assert.equal(r.status, 401);
await assert.rejects(connect('sp_test_invalida'));
await assert.rejects(connect(null));
assert.equal((await inMemoryFetch(BASE + '/mcp', { headers: { Authorization: `Bearer ${testKey}` } })).status, 405);

const live = await connect(liveKey);
const liveNames = (await live.listTools()).tools.map(t => t.name);
assert.ok(!liveNames.includes('simulate_pix_payment') && !liveNames.includes('v1_simulate_payment'), 'produção não mostra simulação');
assert.ok(liveNames.includes('create_pix_charge'));
await live.close();

const ro = await connect(readOnlyKey);
const roNames = (await ro.listTools()).tools.map(t => t.name).sort();
assert.deepEqual(roNames, ['check_pix_status', 'get_charge', 'get_fee_table', 'list_charges']);
await ro.close();

const scoped = await connect(testKey, '/mcp?toolsets=pix,account');
const scopedNames = (await scoped.listTools()).tools.map(t => t.name);
assert.ok(scopedNames.includes('create_pix_charge') && scopedNames.includes('get_balance') && !scopedNames.includes('create_checkout'));
await scoped.close();
assert.equal((await post('/mcp?toolsets=nada', { Authorization: `Bearer ${testKey}` })).status, 400);

// chave na URL (ChatGPT e outros clientes sem header)
const viaUrl = await connect(null, `/mcp/k/${testKey}`);
assert.equal((await viaUrl.listTools()).tools.length, TOOLS.length);
await viaUrl.close();
assert.equal((await post('/mcp/k/sp_test_invalida')).status, 401);
console.log('✔ Autenticação (401 sem chave e com chave inválida), produção sem simulação, permissões, toolsets e chave na URL');

// limite de requisições: o mesmo limite por lojista da API
const limited = createApp(store, { rateLimitPerSecond: 2 });
const statuses: number[] = [];
for (let i = 0; i < 6; i++) {
  const res = await limited.fetch(new Request(BASE + '/mcp', { method: 'POST', headers: { Authorization: `Bearer ${testKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }));
  statuses.push(res.status);
}
assert.ok(statuses.includes(429), `esperava 429: ${statuses}`);
console.log('✔ Limite de requisições por lojista vale no /mcp');

// ---------- function calling (DeepSeek e APIs compatíveis com OpenAI) ----------
const tj = await (await inMemoryFetch(BASE + '/mcp/tools.json')).json() as any[];
assert.equal(tj.length, TOOLS.length);
for (const t of tj) {
  assert.equal(t.type, 'function');
  assert.match(t.function.name, /^[a-z0-9_]{1,64}$/);
  assert.equal(t.function.parameters.type, 'object');
  assert.equal(t.function.parameters.additionalProperties, false);
}
assert.match(tj.find(t => t.function.name === 'refund_charge').function.description, /irreversível/i);
assert.ok(!(await (await inMemoryFetch(BASE + '/mcp/tools.json?mode=live')).json() as any[]).some(t => t.function.name === 'simulate_pix_payment'));
const call = (body: unknown, key: string | null = testKey) =>
  inMemoryFetch(BASE + '/mcp/call', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
r = await call({ name: 'create_pix_charge', arguments: JSON.stringify({ amount: 1000 }) }); // a OpenAI manda arguments como texto
assert.equal(r.status, 200);
const viaCall = data(await r.json());
assert.match(viaCall.id, /^pix_char_/);
assert.equal((await call({ name: 'create_pix_charge', arguments: {} }, null)).status, 401);
assert.ok(((await (await call({ name: 'nao_existe', arguments: {} })).json()) as any).isError);
assert.equal((await call({ name: 'create_pix_charge', arguments: { amount: 1000 } }, readOnlyKey)).status, 403);
assert.equal((await call({ name: 'simulate_pix_payment', arguments: { id: viaCall.id } }, liveKey)).status, 403);

const llms = await inMemoryFetch(BASE + '/llms.txt');
assert.equal(llms.status, 200);
const llmsText = await llms.text();
assert.match(llmsText, /^# Dona Maria Pay/);
assert.match(llmsText, /\/mcp\/tools\.json/);
console.log('✔ tools.json (function calling), /mcp/call e /llms.txt');

// ---------- pacote stdio (npx mariapay-mcp) contra a API de verdade em HTTP ----------
const PORT = 4031;
const server = serve({ fetch: app.fetch, port: PORT });
try {
  const stdio = new Client({ name: 'teste-stdio', version: '1.0.0' });
  await stdio.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'packages/mcp/src/cli.ts'],
    env: { ...process.env as Record<string, string>, MARIAPAY_API_KEY: testKey, MARIAPAY_BASE_URL: `http://localhost:${PORT}` },
    stderr: 'ignore',
  }));
  const st = await stdio.listTools();
  assert.equal(st.tools.length, TOOLS.length);
  const fund = data(await stdio.callTool({ name: 'create_pix_charge', arguments: { amount: 10000 } }));
  data(await stdio.callTool({ name: 'simulate_pix_payment', arguments: { id: fund.id } }));
  const sp = data(await stdio.callTool({ name: 'create_pix_charge', arguments: { amount: 2500 } }));
  assert.equal(data(await stdio.callTool({ name: 'simulate_pix_payment', arguments: { id: sp.id } })).status, 'PAID');
  assert.equal(data(await stdio.callTool({ name: 'refund_charge', arguments: { id: sp.id } })).amount, 2500);
  assert.equal(JSON.parse((await stdio.readResource({ uri: 'mariapay://fees' }) as any).contents[0].text)[1].fee, 349);
  await stdio.close();

  const bad = new Client({ name: 'teste-stdio', version: '1.0.0' });
  await bad.connect(new StdioClientTransport({
    command: process.execPath, args: ['--import', 'tsx', 'packages/mcp/src/cli.ts'],
    // nomes antigos SNIPERPAY_* ainda valem: a chave inválida chega à API local e volta 401
    env: { ...process.env as Record<string, string>, SNIPERPAY_API_KEY: 'sp_test_invalida', SNIPERPAY_BASE_URL: `http://localhost:${PORT}` }, stderr: 'ignore',
  }));
  const denied = await bad.callTool({ name: 'get_balance', arguments: {} });
  assert.ok(denied.isError && /401/.test(text(denied)));
  await bad.close();
} finally {
  server.close();
}
console.log('✔ Pacote stdio: lista, Pix criar → simular → reembolsar, recurso de taxas e chave inválida');
console.log('\n🎯 MCP ok');
process.exit(0);
