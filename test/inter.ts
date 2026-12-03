// Banco Inter contra um Inter falso em memória: nenhuma chamada sai para a internet.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

// o ambiente precisa estar pronto antes de carregar a config
for (const k of ['PIX_PROVIDER', 'BOLETO_PROVIDER', 'PSP_PROVIDER', 'DATABASE_URL', 'CORA_CLIENT_ID', 'CORA_CERT_BASE64', 'CORA_KEY_BASE64']) delete process.env[k];
Object.assign(process.env, {
  PSP_PROVIDER: 'inter', INTER_ENV: 'sandbox',
  INTER_CLIENT_ID: 'cli-inter', INTER_CLIENT_SECRET: 'sec-inter',
  INTER_CERT_BASE64: Buffer.from('-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n').toString('base64'),
  INTER_KEY_BASE64: Buffer.from('-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----\n').toString('base64'),
  INTER_PIX_KEY: '65822139000166', INTER_ACCOUNT: '0012345678',
  PSP_WEBHOOK_TOKEN: 'tok-inter', PUBLIC_URL: 'http://localhost:4030',
});

const { serve } = await import('@hono/node-server');
const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { MemoryStore } = await import('../src/store.js');
const { generateApiKey, generateWebhookSecret, hashKey, newId, rand } = await import('../src/ids.js');
const { buildStaticBrCode, isValidBrCode } = await import('../src/brcode.js');
const { addMonths, buildBarcode, isValidBarcode } = await import('../src/boleto.js');
const { todaySP } = await import('../src/validate.js');
const { INTER_BASE_URL, INTER_SCOPES, interClient, registerInterWebhooks } = await import('../src/providers/inter.js');
const { MariaPay } = await import('../sdk/index.js');

// ---------- config ----------
assert.equal(config.pixProvider, 'inter'); assert.equal(config.boletoProvider, 'inter');
assert.equal(config.inter.env, 'sandbox'); assert.equal(config.inter.account, '12345678'); // sem zeros à esquerda
assert.equal(INTER_BASE_URL.sandbox, 'https://cdpj-sandbox.partners.uatinter.co');
assert.equal(INTER_BASE_URL.production, 'https://cdpj.partners.bancointer.com.br');
console.log('✔ Inter: PSP_PROVIDER=inter, URLs, x-conta-corrente');

// ---------- Inter falso ----------
type Req = { method: string; path: string; headers: Record<string, string>; body: any };
const reqs: Req[] = [];
const cobs = new Map<string, any>();
const cobrancas = new Map<string, any>();
const refunds: any[] = [];
const webhooks: Record<string, string> = {};
let tokens = 0; let fail401 = 0; let processingReads = 0; let seq = 0;
const TXID = /^[a-zA-Z0-9]{26,35}$/;

const interFetch = (env: 'sandbox' | 'production') => async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const base = INTER_BASE_URL[env];
  assert.ok(url.startsWith(base), url);
  const path = url.slice(base.length);
  const r = (status: number, body?: unknown) => ({ status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const bad = (detail: string, propriedade?: string) => r(400, { title: 'Requisição inválida', status: 400, detail, violacoes: propriedade ? [{ razao: detail, propriedade }] : [] });
  if (path === '/oauth/v2/token') {
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const f = new URLSearchParams(init.body);
    assert.deepEqual([f.get('client_id'), f.get('client_secret'), f.get('grant_type'), f.get('scope')], ['cli-inter', 'sec-inter', 'client_credentials', INTER_SCOPES]);
    tokens++;
    return r(200, { access_token: `tok${tokens}`, token_type: 'Bearer', expires_in: 3600, scope: INTER_SCOPES });
  }
  const body = init.body ? JSON.parse(init.body) : undefined;
  reqs.push({ method: init.method, path, headers: init.headers, body });
  if (fail401 > 0) { fail401--; return r(401); }
  assert.match(init.headers.Authorization, /^Bearer tok\d+$/);
  assert.equal(init.headers['x-conta-corrente'], '12345678');
  const sandboxOnly = () => env !== 'sandbox';

  // ---- Pix ----
  let m = path.match(/^\/pix\/v2\/cob\/([^/]+)$/);
  if (m) {
    const txid = decodeURIComponent(m[1]);
    if (init.method === 'PUT') {
      if (!TXID.test(txid)) return bad('txid inválido', 'txid');
      if (!body.chave) return bad('chave obrigatória', 'chave');
      if (!/^\d{1,10}\.\d{2}$/.test(body.valor.original)) return bad('valor inválido', 'valor.original');
      const cob = { ...body, txid, revisao: 0, status: 'ATIVA', location: 'spi-h.inter.co/x', pixCopiaECola: buildStaticBrCode({ pixKey: body.chave, merchantName: 'VERTAL COMPANY', merchantCity: 'SAO PAULO', amountCents: Math.round(Number(body.valor.original) * 100), txid: txid.slice(0, 25) }), pix: [] };
      cobs.set(txid, cob); return r(201, cob);
    }
    const cob = cobs.get(txid); if (!cob) return r(404, { title: 'Cobrança não encontrada', status: 404 });
    if (init.method === 'GET') return r(200, cob);
    if (init.method === 'PATCH') { if (cob.status !== 'ATIVA') return bad('Cobrança não está ATIVA'); cob.status = body.status; return r(200, cob); }
  }
  m = path.match(/^\/pix\/v2\/cob\/pagar\/([^/]+)$/);
  if (m && init.method === 'POST') {
    if (sandboxOnly()) return r(404);
    const cob = cobs.get(m[1]); if (!cob) return r(404);
    assert.equal(body.valor, Number(cob.valor.original));
    const e2e = `E00416968${rand(23)}`;
    cob.status = 'CONCLUIDA'; cob.pix = [{ endToEndId: e2e, txid: cob.txid, valor: cob.valor.original, horario: new Date().toISOString() }];
    return r(201, { e2e });
  }
  m = path.match(/^\/pix\/v2\/pix\/([^/]+)\/devolucao\/([^/]+)$/);
  if (m && init.method === 'PUT') {
    const e2e = decodeURIComponent(m[1]);
    const cob = [...cobs.values()].find(c => c.pix?.[0]?.endToEndId === e2e); if (!cob) return r(404, { title: 'Pix não encontrado' });
    if (!/^[a-zA-Z0-9]{1,35}$/.test(m[2])) return bad('id inválido', 'id');
    if (Number(body.valor) > Number(cob.valor.original)) return bad('valor excede o Pix', 'valor');
    const dev = { id: m[2], rtrId: `D00416968${rand(23)}`, valor: body.valor, horario: { solicitacao: new Date().toISOString() }, status: 'EM_PROCESSAMENTO' };
    refunds.push({ e2e, ...dev, descricao: body.descricao }); return r(201, dev);
  }
  m = path.match(/^\/pix\/v2\/webhook\/([^/]+)$/);
  if (m) {
    if (init.method === 'PUT') { assert.match(body.webhookUrl, /^https:\/\//); webhooks.pix = body.webhookUrl; return r(204); }
    if (init.method === 'GET') return webhooks.pix ? r(200, { webhookUrl: webhooks.pix, chave: decodeURIComponent(m[1]), criacao: new Date().toISOString() }) : r(404);
  }

  // ---- Cobrança v3 ----
  if (path === '/cobranca/v3/cobrancas' && init.method === 'POST') {
    if (body.valorNominal < 2.5) return bad('valorNominal deve ser maior ou igual a 2.5', 'valorNominal');
    if (!body.seuNumero || body.seuNumero.length > 15) return bad('seuNumero inválido', 'seuNumero');
    for (const k of ['cpfCnpj', 'nome', 'tipoPessoa', 'cep', 'endereco', 'cidade', 'uf']) if (!body.pagador?.[k]) return bad('obrigatório', `pagador.${k}`);
    if (body.dataVencimento < todaySP()) return bad('data de vencimento no passado', 'dataVencimento');
    const id = randomUUID();
    const cents = Math.round(body.valorNominal * 100);
    const code = buildBarcode('077', cents, body.dataVencimento, String(++seq).padStart(25, '0'));
    const pixTxid = rand(30);
    cobrancas.set(id, {
      reads: 0, req: body,
      cobranca: { codigoSolicitacao: id, seuNumero: body.seuNumero, situacao: 'A_RECEBER', valorNominal: body.valorNominal.toFixed(2), dataVencimento: body.dataVencimento, tipoCobranca: 'SIMPLES' },
      boleto: { nossoNumero: String(seq), codigoBarras: code, linhaDigitavel: '0'.repeat(47) },
      pix: { txid: pixTxid, pixCopiaECola: buildStaticBrCode({ pixKey: '65822139000166', merchantName: 'VERTAL COMPANY', merchantCity: 'SAO PAULO', amountCents: cents, txid: pixTxid.slice(0, 25) }) },
    });
    return r(200, { codigoSolicitacao: id });
  }
  m = path.match(/^\/cobranca\/v3\/cobrancas\/([0-9a-f-]{36})(\/pdf|\/cancelar|\/pagar)?$/);
  if (m) {
    const cb = cobrancas.get(m[1]); if (!cb) return r(404);
    if (!m[2] && init.method === 'GET') {
      cb.reads++;
      if (processingReads > 0) { processingReads--; return r(200, { cobranca: { ...cb.cobranca, situacao: 'EM_PROCESSAMENTO' } }); }
      return r(200, { cobranca: cb.cobranca, boleto: cb.boleto, pix: cb.pix });
    }
    if (m[2] === '/pdf') return r(200, { pdf: Buffer.from('%PDF-1.4 boleto inter').toString('base64') });
    if (m[2] === '/cancelar' && init.method === 'POST') {
      assert.ok(body.motivoCancelamento.length <= 50);
      if (cb.cobranca.situacao !== 'A_RECEBER') return bad('Cobrança não pode ser cancelada');
      cb.cobranca.situacao = 'CANCELADO'; return r(202);
    }
    if (m[2] === '/pagar' && init.method === 'POST') {
      if (sandboxOnly()) return r(404);
      assert.ok(['BOLETO', 'PIX'].includes(body.pagarCom));
      cb.cobranca.situacao = 'RECEBIDO'; cb.cobranca.valorTotalRecebido = cb.cobranca.valorNominal; return r(204);
    }
  }
  if (path === '/cobranca/v3/cobrancas/webhook') {
    if (init.method === 'PUT') { assert.match(body.webhookUrl, /^https:\/\//); webhooks.cobranca = body.webhookUrl; return r(204); }
    if (init.method === 'GET') return r(200, { webhookUrl: webhooks.cobranca, criacao: new Date().toISOString() });
  }
  return r(404);
};
const payCob = (txid: string) => { const c = cobs.get(txid)!; c.status = 'CONCLUIDA'; c.pix = [{ endToEndId: `E${rand(31)}`, txid, valor: c.valor.original }]; return c.pix[0].endToEndId as string; };
const payCobranca = (id: string) => { cobrancas.get(id)!.cobranca.situacao = 'RECEBIDO'; };

// ---------- webhook do lojista ----------
const events: any[] = [];
const hook = createServer((req, res) => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => { events.push(JSON.parse(b)); res.end('ok'); }); }).listen(4031);
const waitFor = async (fn: () => boolean) => { for (let i = 0; i < 80 && !fn(); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(fn(), 'tempo esgotado'); };

const store = new MemoryStore();
const merchantId = newId('mer');
await store.createMerchant({ id: merchantId, name: 'Loja Inter', webhookUrl: null, webhookSecret: generateWebhookSecret() });
const liveKey = generateApiKey('live');
await store.createApiKey({ id: newId('key'), merchantId, mode: 'live', hash: hashKey(liveKey), prefix: '' });
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, interClient: interClient({ fetch: interFetch('sandbox'), pollDelays: [0, 0, 0] }) });
const server = serve({ fetch: app.fetch, port: 4030 });
const B = 'http://localhost:4030';
const sp = new MariaPay(liveKey, { baseUrl: B });
await sp.webhooks.setUrl('http://localhost:4031/hook');
const post = (path: string, body: unknown) => fetch(`${B}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const customer = { name: 'Ana Souza', email: 'ana@exemplo.com', taxId: '529.982.247-25', cellphone: '+55 11 98765-4321' };
const address = { zipCode: '04849-065', street: 'Rua Francisco Milano', number: '144', neighborhood: 'Jardim', city: 'São Paulo', state: 'sp' };

// ---------- Pix ----------
const pix = await sp.pix.create({ amount: 1000, description: 'Plano VERTAL', customer, expiresIn: 3600 });
assert.equal(pix.status, 'PENDING'); assert.equal(pix.fee, 49); assert.equal(pix.netAmount, 951); // taxa da Dona Maria Pay não muda
assert.ok(isValidBrCode(pix.brCode!));
const put = reqs.at(-1)!;
assert.equal(put.method, 'PUT'); assert.match(put.path, /^\/pix\/v2\/cob\/[a-zA-Z0-9]{32}$/);
assert.deepEqual(put.body, { calendario: { expiracao: 3600 }, valor: { original: '10.00' }, chave: '65822139000166', solicitacaoPagador: 'Plano VERTAL', devedor: { nome: 'Ana Souza', cpf: '52998224725' } });
const pixRow = (await store.getCharge(pix.id, merchantId))!;
assert.equal(pixRow.provider, 'inter'); assert.equal(pixRow.txid.length, 32);
const semCliente = await sp.pix.create({ amount: 500 }); // no Inter o devedor é opcional
assert.equal(reqs.at(-1)!.body.devedor, undefined); assert.equal(semCliente.status, 'PENDING');
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING'); // consulta no Inter: ATIVA
assert.equal(tokens, 1);

// webhook Pix: token errado é recusado; o aviso sozinho não dá baixa; a consulta confirma e guarda o endToEndId
assert.equal((await post('/psp/inter/errado', { pix: [{ txid: pixRow.txid }] })).status, 403);
assert.equal((await post('/psp/inter/tok-inter', { pix: [{ txid: pixRow.txid, endToEndId: 'Efalso' }] })).status, 200); await app.settlePsp();
assert.equal((await sp.pix.get(pix.id)).status, 'PENDING'); // o Inter ainda diz ATIVA
const e2e = payCob(pixRow.txid);
assert.equal((await post('/psp/inter/tok-inter/pix', { pix: [{ txid: pixRow.txid, endToEndId: e2e, valor: '10.00' }] })).status, 200); await app.settlePsp(); // URL com /pix também
const paidPix = await sp.pix.get(pix.id);
assert.equal(paidPix.status, 'PAID'); assert.equal(paidPix.endToEndId, e2e);
await waitFor(() => events.some(e => e.event === 'charge.paid' && e.data.id === pix.id));
assert.equal((await post('/psp/inter/tok-inter', { pix: [{ txid: 'desconhecido' }] })).status, 200); // fora da Dona Maria Pay: 200 para não repetir
assert.equal((await post('/psp/inter/tok-inter', { qualquer: 1 })).status, 200);
console.log('✔ Inter Pix: PUT /cob/:txid, devedor opcional, webhook com token + consulta, endToEndId guardado, charge.paid');

// token em cache (60 min); 401 renova uma vez
fail401 = 1;
const p2 = await sp.pix.create({ amount: 700, customer });
assert.equal(tokens, 2); assert.equal(p2.status, 'PENDING');
// cancelamento: PATCH status REMOVIDA_PELO_USUARIO_RECEBEDOR
const p2Row = (await store.getCharge(p2.id, merchantId))!;
assert.equal((await sp.pix.cancel(p2.id)).status, 'CANCELLED');
assert.deepEqual([reqs.at(-1)!.method, reqs.at(-1)!.path, reqs.at(-1)!.body], ['PATCH', `/pix/v2/cob/${p2Row.txid}`, { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' }]);
// sandbox: simulate-payment com chave live paga a cob no Inter e confirma pela consulta
const p3 = await sp.pix.simulatePayment((await sp.pix.create({ amount: 900, customer })).id);
assert.equal(p3.status, 'PAID'); assert.match(p3.endToEndId!, /^E00416968/);
assert.ok(reqs.some(r => r.method === 'POST' && r.path.startsWith('/pix/v2/cob/pagar/') && r.body.valor === 9));
// pago depois de expirar: o webhook ainda dá baixa
const p4 = await sp.pix.create({ amount: 600, customer, expiresIn: 60 });
const p4Row = (await store.getCharge(p4.id, merchantId))!;
await store.updateCharge(p4.id, { status: 'EXPIRED' });
payCob(p4Row.txid);
await post('/psp/inter/tok-inter', { pix: [{ txid: p4Row.txid }] }); await app.settlePsp();
assert.equal((await sp.pix.get(p4.id)).status, 'PAID');
console.log('✔ Inter: token em cache e renovado no 401, cancelamento, pagamento no sandbox, pagamento após expirar');

// ---------- boleto com Pix ----------
const due = addMonths(todaySP(), 1);
await assert.rejects(sp.boletos.create({ amount: 15000, dueDate: due, description: 'Sem endereço', customer }), /exige o endereço do pagador/);
const before = reqs.length;
processingReads = 1; // primeira consulta ainda EM_PROCESSAMENTO
const bol = await sp.boletos.create({ amount: 15000, dueDate: due, description: 'Mensalidade', customer: { ...customer, taxId: '65.822.139/0001-66', address }, finePercent: 2, interestMonthly: 1 });
assert.equal(reqs.length - before, 3); // POST + 2 consultas
const emit = reqs[before]!;
assert.deepEqual([emit.method, emit.path], ['POST', '/cobranca/v3/cobrancas']);
assert.equal(emit.body.valorNominal, 150); assert.equal(emit.body.dataVencimento, due); assert.equal(emit.body.numDiasAgenda, 30);
assert.ok(emit.body.seuNumero.length <= 15);
assert.deepEqual(emit.body.formasRecebimento, ['BOLETO', 'PIX']);
assert.deepEqual(emit.body.multa, { codigo: 'PERCENTUAL', taxa: 2 }); assert.deepEqual(emit.body.mora, { codigo: 'TAXAMENSAL', taxa: 1 });
assert.deepEqual(emit.body.pagador, { cpfCnpj: '65822139000166', tipoPessoa: 'JURIDICA', nome: 'Ana Souza', endereco: 'Rua Francisco Milano', numero: '144', bairro: 'Jardim', cidade: 'São Paulo', uf: 'SP', cep: '04849065', email: 'ana@exemplo.com', ddd: '11', telefone: '987654321' });
assert.equal(bol.fee, 525);
assert.ok(isValidBrCode(bol.brCode!)); // Pix do boleto
assert.ok(isValidBarcode(bol.boleto!.barcode)); assert.match(bol.boleto!.digitableLine, /^\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}$/);
assert.equal(bol.boleto!.pdfUrl, `${B}/pay/${bol.id}/boleto.pdf`);
const pdf = await fetch(bol.boleto!.pdfUrl!);
assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.equal(await pdf.text(), '%PDF-1.4 boleto inter');
await assert.rejects(sp.boletos.create({ amount: 999, dueDate: due, description: 'x', customer: { ...customer, address } }), /Boleto a partir de R\$ 10,00/);
// webhook de cobrança (array) confirma pela consulta
assert.equal((await post('/psp/inter/tok-inter/cobranca', [{ codigoSolicitacao: bol.boleto!.providerChargeId, situacao: 'RECEBIDO' }])).status, 200); await app.settlePsp();
assert.equal((await sp.boletos.get(bol.id)).status, 'PENDING'); // o Inter ainda diz A_RECEBER
payCobranca(bol.boleto!.providerChargeId);
await post('/psp/inter/tok-inter/cobranca', [{ codigoSolicitacao: bol.boleto!.providerChargeId, situacao: 'RECEBIDO', origemRecebimento: 'PIX' }]); await app.settlePsp();
assert.equal((await sp.boletos.get(bol.id)).status, 'PAID');
// linha digitável que chega depois: a consulta seguinte completa o boleto
processingReads = 10;
const late = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Atrasado', customer: { ...customer, address } });
assert.equal(late.boleto!.barcode, ''); processingReads = 0;
const filled = await sp.boletos.get(late.id);
assert.ok(isValidBarcode(filled.boleto!.barcode)); assert.ok(isValidBrCode(filled.brCode!));
assert.equal((await sp.boletos.simulatePayment(late.id)).status, 'PAID');
assert.ok(reqs.some(r => r.path.endsWith('/pagar') && r.body.pagarCom === 'BOLETO'));
const bol3 = await sp.boletos.create({ amount: 5000, dueDate: due, description: 'Cancelar', customer: { ...customer, address } });
assert.equal((await sp.boletos.cancel(bol3.id)).status, 'CANCELLED');
assert.equal(cobrancas.get(bol3.boleto!.providerChargeId).cobranca.situacao, 'CANCELADO');
const car = await sp.boletos.createCarne({ totalAmount: 30000, installments: 3, firstDueDate: due, description: 'Curso', customer: { ...customer, address } });
assert.equal(car.parcels.length, 3);
assert.deepEqual(car.parcels.map((p: any) => p.boleto!.dueDate), [due, addMonths(due, 1), addMonths(due, 2)]);
const seus = [...cobrancas.values()].slice(-3).map(c => c.req.seuNumero);
assert.equal(new Set(seus).size, 3); assert.ok(seus.every(s => s.length <= 15));
console.log('✔ Inter boleto: emissão assíncrona, endereço obrigatório, multa/mora, PDF, webhook de cobrança, linha que chega depois, sandbox, cancelamento, carnê');

// ---------- v2: transparente, checkout hospedado, reembolso por devolução ----------
const sp2 = sp.v2;
const tx = await sp2.transparents.create({ method: 'PIX', data: { amount: 2500, customer } });
assert.ok(isValidBrCode(tx.brCode!));
assert.equal((await sp2.transparents.simulatePayment(tx.id)).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'transparent.completed' && JSON.stringify(e.data).includes(tx.id)));
const net0 = (await sp.balance()).net;
const ref = await sp2.transparents.refund(tx.id, 'Cliente desistiu');
assert.equal(ref.amount, 2500); assert.equal(ref.status, 'PROCESSING');
const txRow = (await store.getCharge(tx.id, merchantId))!;
assert.equal(txRow.status, 'REFUNDED'); assert.equal(txRow.refund!.feeReturned, false); assert.match(txRow.refund!.providerId!, /^D00416968/);
const dev = refunds.at(-1)!;
assert.equal(dev.e2e, txRow.endToEndId); assert.equal(dev.valor, '25.00'); assert.equal(dev.descricao, 'Cliente desistiu'); assert.match(dev.id, /^[a-zA-Z0-9]{1,35}$/);
assert.equal((await sp.balance()).net, net0 - 2500); // valor total sai do saldo, a taxa não volta
await waitFor(() => events.some(e => e.event === 'transparent.refunded'));
const again = await fetch(`${B}/v2/transparents/refund`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tx.id }) }).then(r => r.json());
assert.equal(again.error, 'Esta cobrança já foi reembolsada.');

const txBol = await sp2.transparents.create({ method: 'BOLETO', data: { amount: 4000, customer: { ...customer, address } } as any });
assert.ok(txBol.id);
assert.equal(cobrancas.get([...cobrancas.keys()].at(-1)!).req.pagador.cep, '04849065');
const txBolErr = await fetch(`${B}/v2/transparents/create`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'BOLETO', data: { amount: 4000, customer: { name: 'Bruno Lima', taxId: '11144477735', email: 'bruno@exemplo.com' } } }) }).then(r => r.json());
assert.match(txBolErr.error, /exige o endereço do pagador/);
const bolRef = await fetch(`${B}/v2/transparents/refund`, { method: 'POST', headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: txBol.id }) }).then(r => r.json());
assert.equal(bolRef.success, false); // boleto não tem reembolso
assert.equal((await store.getCharge(txBol.id, merchantId))!.status, 'PENDING');

const prod = await sp2.products.create({ externalId: 'curso', name: 'Curso', price: 4990 });
const ck = await sp2.checkouts.create({ items: [{ id: prod.id, quantity: 1 }] });
const start = await post(`/pay/${ck.id}/start`, { method: 'PIX', customer }).then(r => r.json());
assert.ok(start.data?.chargeId, JSON.stringify(start));
const ckRow = (await store.getCharge(start.data.chargeId, merchantId))!;
assert.equal(ckRow.provider, 'inter');
payCob(ckRow.txid);
await post('/psp/inter/tok-inter', { pix: [{ txid: ckRow.txid }] }); await app.settlePsp();
assert.equal((await sp2.checkouts.get({ id: ck.id })).status, 'PAID');
await waitFor(() => events.some(e => e.event === 'checkout.completed'));
console.log('✔ Inter v2: transparente (sandbox), devolução Pix do valor total sem devolver a taxa, boleto sem reembolso, checkout hospedado pago pelo webhook');

// ---------- produção: sem simulação; cadastro dos webhooks ----------
const appProd = createApp(store, { rateLimitPerSecond: 1_000_000, interClient: interClient({ fetch: interFetch('production'), env: 'production', pollDelays: [0] }) });
const serverProd = serve({ fetch: appProd.fetch, port: 4032 });
const spProd = new MariaPay(liveKey, { baseUrl: 'http://localhost:4032' });
const pp = await spProd.pix.create({ amount: 1000, customer });
await assert.rejects(spProd.pix.simulatePayment(pp.id), /Disponível apenas com chave sp_test_/);

const wh = await registerInterWebhooks({ pix: 'https://api.exemplo.com/psp/inter/tok', cobranca: 'https://api.exemplo.com/psp/inter/tok/cobranca' }, interClient({ fetch: interFetch('sandbox') }));
assert.equal(wh.pix.webhookUrl, 'https://api.exemplo.com/psp/inter/tok'); assert.equal(wh.cobranca.webhookUrl, 'https://api.exemplo.com/psp/inter/tok/cobranca');
assert.ok(reqs.some(r => r.method === 'PUT' && r.path === '/pix/v2/webhook/65822139000166'));
console.log('✔ Inter produção: simulate-payment recusado; cadastro dos webhooks Pix e Cobrança\n\n🎯 Testes do Inter passaram');

server.close(); serverProd.close(); hook.close();
process.exit(0);
