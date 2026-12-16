// Setas de voltar: a tela principal do Pay é a tela depois do login (/app). A documentação, a privacidade
// e a página inicial pública (/) levam até ela; as outras páginas têm seta de voltar.
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = 'adm_' + 'y'.repeat(40);
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { appHtml, appJs } = await import('../src/app-ui.js');

const app = createApp(new MemoryStore(), { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true });
const page = async (path: string) => (await app.request(path, { headers: { Accept: 'text/html' } })).text();
const call = async (method: string, path: string, key: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};

// /docs: seta no topo que leva à tela principal
const docs = await page('/docs');
assert.match(docs, /<header><a class="back" href="\/app" aria-label="Voltar para a tela principal"/, 'docs: seta para /app');
console.log('✔ /docs: seta para a tela principal');

// página inicial pública: seta para a tela principal do Pay (a tela depois do login)
const home = await page('/');
assert.match(home, /<a class="back" href="\/app" aria-label="Ir para a tela principal do Pay"/, 'página inicial: seta para /app');
assert.ok(home.includes('href="/docs">Ver documentação</a>'), 'página inicial mantém os botões');
console.log('✔ /: seta para a tela principal do Pay (/app)');

// privacidade: seta no topo, volta para a página anterior do site ou para /app
const priv = await page('/app/privacidade');
assert.match(priv, /<a class="back" id="back" href="\/app" aria-label="Voltar"/);
assert.ok(priv.includes('history.back()') && priv.includes('<a href="/app">Voltar</a>'), 'privacidade: volta no histórico e mantém o link antigo');
console.log('✔ /app/privacidade: seta de voltar');

// app do lojista: seta no topo (abas) e na entrada/cadastro
const shell = appHtml();
assert.ok(shell.includes('id="top-back"') && shell.includes('id="auth-back"'), 'app: setas no topo e na entrada');
const js = appJs();
assert.ok(js.includes("const BACK_TABS = ['cobrancas', 'links', 'integracao', 'conta'];"), 'app: abas com seta');
assert.ok(js.includes("back.href = toList ? '#/cobrancas' : '#/inicio';"), 'app: detalhe volta para Cobranças, abas para Início');
console.log('✔ /app: setas no topo das abas e na entrada');

// páginas do pagador: seta que volta no histórico (só aparece se houver página anterior)
const m = await call('POST', '/admin/merchants', process.env.ADMIN_TOKEN!, { name: 'Loja Setas', live: false });
const key = m.json.data.apiKeys.test as string;
await call('POST', '/v1/pix/keys', key, {});
const ch = await call('POST', '/v1/pix/charges', key, { amount: 1000, description: 'Pedido' });
const pay = await page(`/pay/${ch.json.data.id}`);
assert.ok(pay.includes('id="mp-back"') && pay.includes('history.length<2'), 'checkout v1: seta pelo histórico');

const prod = await call('POST', '/v2/products/create', key, { externalId: 'p1', name: 'Peça', price: 1500 });
const semRetorno = await call('POST', '/v2/checkouts/create', key, { items: [{ id: prod.json.data.id, quantity: 1 }], methods: ['PIX'] });
const v2a = await page(`/pay/${semRetorno.json.data.id}`);
assert.ok(v2a.includes('id="mp-back"'), 'checkout v2 sem returnUrl: seta pelo histórico');
const comRetorno = await call('POST', '/v2/checkouts/create', key, { items: [{ id: prod.json.data.id, quantity: 1 }], methods: ['PIX'], returnUrl: 'https://loja.exemplo.com/carrinho' });
const v2b = await page(`/pay/${comRetorno.json.data.id}`);
assert.ok(v2b.includes('<a class="arrow" href="https://loja.exemplo.com/carrinho" aria-label="Voltar"'), 'checkout v2 com returnUrl: seta para a loja');
assert.ok(v2b.includes('<a class="back" href="https://loja.exemplo.com/carrinho">Voltar</a>'), 'checkout v2: link "Voltar" antigo continua');
console.log('✔ /pay: setas nas páginas de pagamento (v1 e v2)');

console.log('\n🎯 Setas de voltar: todos os testes passaram');
