// Plano R$ 50: taxa de 0,45% por venda enquanto o plano vale, mensalidade cobrada por Pix dentro da Dona Maria Pay.
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId } from '../src/ids.js';
import { PRO_PERCENT_BPS, cardFeeFor, effectiveTier, feeFor, feeTable, feeTierOf, planActive, proFeeFor } from '../src/fees.js';
import { onPlanChargePaid, planChargeMeta, planConfig, planMetaOf } from '../src/plan.js';
import type { Charge } from '../src/store.js';

const DAY = 86_400_000;

// ---------- Regra da taxa ----------
{
  assert.equal(PRO_PERCENT_BPS, 45, 'padrão: 45 pontos-base = 0,45%');
  assert.equal(proFeeFor(10000), 45, 'R$ 100,00 → R$ 0,45');
  assert.equal(proFeeFor(1000), 5, 'R$ 10,00 → R$ 0,045 → R$ 0,05 (para cima)');
  assert.equal(proFeeFor(1234), 6, 'R$ 12,34 → R$ 0,05553 → R$ 0,06');
  assert.equal(proFeeFor(100000), 450, 'R$ 1.000,00 → R$ 4,50');
  assert.equal(feeFor('pix', 'pro', 10000), 45);
  assert.equal(feeFor('boleto', 'pro', 10000), 45);
  assert.equal(cardFeeFor(10000, 1, 'pro'), 45, 'cartão à vista com plano: 0,45%');
  assert.equal(cardFeeFor(10000, 12, 'pro'), 45, 'cartão 12x com plano: 0,45%');
  // faixas sem plano não mudam
  assert.equal(feeFor('pix', 'platform', 10000), 49);
  assert.equal(feeFor('pix', 'developer', 10000), 25);
  assert.equal(feeFor('boleto', 'platform', 10000), 525);
  assert.equal(cardFeeFor(10000, 1, 'platform'), 588);
  // faixa efetiva
  const future = new Date(Date.now() + DAY), past = new Date(Date.now() - 1000);
  assert.equal(effectiveTier({ feeTier: 'platform', planExpiresAt: future }), 'pro');
  assert.equal(effectiveTier({ feeTier: 'developer', planExpiresAt: future }), 'pro');
  assert.equal(effectiveTier({ feeTier: 'developer', planExpiresAt: past }), 'developer', 'plano vencido volta para a faixa gravada');
  assert.equal(effectiveTier({ feeTier: 'owner', planExpiresAt: future }), 'owner', 'dono continua dono (Pix R$ 0,00)');
  assert.equal(effectiveTier({ feeTier: 'platform', planExpiresAt: null }), 'platform');
  assert.ok(planActive({ planExpiresAt: future }) && !planActive({ planExpiresAt: past }) && !planActive(null));
  const t = feeTable();
  assert.ok(t.every(f => f.proFeeFormatted === '0,45%' && f.proFee === 0.45), 'tabela pública traz a coluna do plano');
  console.log('✔ Plano R$ 50: 0,45% por venda em Pix, boleto e cartão; vencido volta à faixa; dono continua dono');
}

// ---------- Store: ativa, renova a partir do vencimento, não conta o mesmo pagamento duas vezes ----------
{
  const s = new MemoryStore();
  await s.createMerchant({ id: 'mer_a', name: 'A', webhookUrl: null, webhookSecret: 'x', feeTier: 'developer' });
  const now = new Date('2026-12-06T12:00:00-03:00');
  let r = await s.applyPlanPayment({ id: 'p1', merchantId: 'mer_a', chargeId: 'ch1', plan: 'pro', amount: 5000, periodDays: 30, now });
  assert.ok(r.applied); assert.equal(+r.expiresAt!, +now + 30 * DAY);
  r = await s.applyPlanPayment({ id: 'p1b', merchantId: 'mer_a', chargeId: 'ch1', plan: 'pro', amount: 5000, periodDays: 30, now });
  assert.ok(!r.applied, 'mesma cobrança: não soma de novo'); assert.equal(+r.expiresAt!, +now + 30 * DAY);
  r = await s.applyPlanPayment({ id: 'p2', merchantId: 'mer_a', chargeId: 'ch2', plan: 'pro', amount: 5000, periodDays: 30, now: new Date(+now + 10 * DAY) });
  assert.ok(r.applied); assert.equal(+r.expiresAt!, +now + 60 * DAY, 'renovação antes de vencer soma a partir do vencimento');
  const later = new Date(+now + 100 * DAY);
  r = await s.applyPlanPayment({ id: 'p3', merchantId: 'mer_a', chargeId: 'ch3', plan: 'pro', amount: 5000, periodDays: 30, now: later });
  assert.equal(+r.expiresAt!, +later + 30 * DAY, 'depois de vencido, conta a partir do pagamento');
  assert.equal((await s.listPlanPayments('mer_a')).length, 3);
  r = await s.applyPlanPayment({ id: 'p4', merchantId: 'mer_x', chargeId: 'ch4', plan: 'pro', amount: 5000, periodDays: 30 });
  assert.ok(!r.applied, 'loja que não existe: nada');
  console.log('✔ Mensalidade: ativa, renova somando ao vencimento, idempotente por cobrança');
}

// ---------- Fluxo completo pelo app ----------
const store = new MemoryStore();
const BILLING = 'mer_vertal_planos';
await store.createMerchant({ id: BILLING, name: 'Vertal Company', webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier: 'owner' });
const billingKey = generateApiKey('test');
await store.createApiKey({ id: newId('key'), merchantId: BILLING, mode: 'test', hash: hashKey(billingKey), prefix: '' });
const plan = { billingMerchantId: BILLING, chargeMode: 'test' as const };
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, plan });

class Client {
  cookie = ''; csrf = '';
  async req(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const m = /__Host-mp_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
    if (m) this.cookie = `__Host-mp_session=${m[1]}`;
    const j: any = await res.json().catch(() => null);
    if (j?.data?.csrf) this.csrf = j.data.csrf;
    return { status: res.status, body: j };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
}
const api = (method: string, path: string, body?: unknown) =>
  Promise.resolve(app.request(path, { method, headers: { Authorization: `Bearer ${billingKey}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }))
    .then(async (r: Response) => ({ status: r.status, body: (await r.json()) as any }));

const lu = new Client();
{
  let r = await lu.post('/app/api/signup', { name: 'Bolos da Lu', email: 'lu@exemplo.com', password: 'senha-da-lu-1', taxId: '529.982.247-25' });
  assert.equal(r.status, 201);
  r = await lu.get('/app/api/me');
  assert.equal(r.status, 200);
  const mid = r.body.data.merchant.id as string;
  assert.equal(r.body.data.merchant.feeTier, 'developer');
  assert.equal(r.body.data.merchant.effectiveTier, 'developer');
  assert.equal(r.body.data.merchant.plan.active, false);

  // sem plano: Pix de R$ 100,00 paga a taxa da faixa (R$ 0,25)
  r = await lu.post('/app/api/charges', { method: 'PIX', amount: 10000 });
  assert.equal(r.status, 201); assert.equal(r.body.data.fee, 25);

  r = await lu.get('/app/api/plan');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.available, true); assert.equal(r.body.data.active, false);
  assert.equal(r.body.data.priceCents, 5000); assert.equal(r.body.data.percentFormatted, '0,45%');

  // assinar: gera o Pix de R$ 50,00 na conta que recebe os planos
  r = await lu.post('/app/api/plan/subscribe');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const charge = r.body.data.charge;
  assert.equal(charge.amount, 5000); assert.equal(charge.status, 'PENDING'); assert.match(charge.paymentUrl, /\/pay\/pix_char_/);
  const stored = await store.getChargePublic(charge.id);
  assert.equal(stored!.merchantId, BILLING, 'a cobrança é da conta da Vertal, não do lojista');
  assert.equal(stored!.fee, 0, 'conta da Vertal (faixa dono) não paga taxa no próprio Pix');
  assert.equal(r.body.data.plan.pendingCharge.id, charge.id);
  // clicar de novo devolve o mesmo Pix enquanto ele está aberto
  r = await lu.post('/app/api/plan/subscribe');
  assert.equal(r.status, 200); assert.equal(r.body.data.charge.id, charge.id);

  // o lojista não vê a cobrança do plano na lista dele
  r = await lu.get('/app/api/charges');
  assert.ok(!r.body.data.some((x: any) => x.id === charge.id));

  // pagamento confirmado (aqui: simulado na conta de teste da Vertal) → plano liga por 30 dias
  r = await api('POST', `/v1/pix/charges/${charge.id}/simulate-payment`);
  assert.equal(r.status, 200); assert.equal(r.body.data.status, 'PAID');
  r = await lu.get('/app/api/plan');
  assert.equal(r.body.data.active, true); assert.equal(r.body.data.daysLeft, 30);
  assert.equal(r.body.data.pendingCharge, null); assert.equal(r.body.data.payments.length, 1);
  const exp1 = new Date(r.body.data.expiresAt).getTime();
  assert.ok(Math.abs(exp1 - (Date.now() + 30 * DAY)) < 60_000);
  assert.equal(await feeTierOf(store, mid), 'pro');
  r = await lu.get('/app/api/me');
  assert.equal(r.body.data.merchant.effectiveTier, 'pro'); assert.equal(r.body.data.merchant.feeTier, 'developer', 'a faixa gravada não muda');

  // com plano: 0,45% por venda
  r = await lu.post('/app/api/charges', { method: 'PIX', amount: 10000 });
  assert.equal(r.body.data.fee, 45, 'Pix R$ 100,00 com plano: R$ 0,45');
  r = await lu.post('/app/api/charges', { method: 'PIX', amount: 25000 });
  assert.equal(r.body.data.fee, 113, 'Pix R$ 250,00 com plano: R$ 1,125 → R$ 1,13');
  r = await lu.post('/app/api/charges', { method: 'BOLETO', amount: 10000, customer: { name: 'Cliente', taxId: '529.982.247-25' } });
  assert.equal(r.status, 201); assert.equal(r.body.data.fee, 45, 'boleto R$ 100,00 com plano: R$ 0,45');

  // o mesmo pagamento chegando de novo (webhook repetido) não soma outro mês
  const paid = (await store.getChargePublic(charge.id))!;
  const again = await onPlanChargePaid(store, paid, planConfig(plan));
  assert.equal(again!.applied, false);
  assert.equal(+(await store.getMerchant(mid))!.planExpiresAt!, exp1);

  // renovar antes de vencer: mais 30 dias a partir do vencimento
  r = await lu.post('/app/api/plan/subscribe');
  assert.equal(r.status, 201); assert.notEqual(r.body.data.charge.id, charge.id);
  await api('POST', `/v1/pix/charges/${r.body.data.charge.id}/simulate-payment`);
  r = await lu.get('/app/api/plan');
  assert.equal(new Date(r.body.data.expiresAt).getTime(), exp1 + 30 * DAY); assert.equal(r.body.data.payments.length, 2);

  // venceu: volta sozinho para a faixa gravada (developer, Pix R$ 0,25)
  store.merchants.get(mid)!.planExpiresAt = new Date(Date.now() - 1000);
  r = await lu.post('/app/api/charges', { method: 'PIX', amount: 10000 });
  assert.equal(r.body.data.fee, 25);
  r = await lu.get('/app/api/plan');
  assert.equal(r.body.data.active, false); assert.equal(r.body.data.daysLeft, 0);
  console.log('✔ Assinar pelo app: Pix de R$ 50,00 na conta da Vertal, plano liga ao pagar, 0,45% por venda, renova, vence e volta');

  // ---------- Segurança: só a cobrança certa liga o plano ----------
  const base: Charge = {
    id: 'pix_char_fake', merchantId: BILLING, mode: 'test', kind: 'pix', provider: 'test', txid: 't', amount: 5000, fee: 0, description: null,
    status: 'PAID', brCode: '', boleto: null, customer: null, metadata: planChargeMeta(mid, planConfig(plan)) as any, endToEndId: null,
    expiresAt: new Date(), paidAt: new Date(), createdAt: new Date(),
  };
  const cfg = planConfig(plan);
  assert.ok(planMetaOf(base, cfg));
  assert.equal(planMetaOf({ ...base, merchantId: mid }, cfg), null, 'outra conta com os mesmos metadados: ignora');
  assert.equal(planMetaOf({ ...base, mode: 'live' }, cfg), null, 'modo diferente do configurado: ignora');
  assert.equal(planMetaOf({ ...base, amount: 100 }, cfg), null, 'valor diferente do plano: ignora');
  assert.equal(planMetaOf({ ...base, metadata: { ...base.metadata, periodDays: 9999 } }, cfg), null, 'período absurdo: ignora');
  assert.equal(planMetaOf(base, planConfig({ chargeMode: 'test', billingMerchantId: '' })), null, 'sem conta configurada: nada liga');
  assert.equal(await onPlanChargePaid(store, { ...base, status: 'PENDING' }, cfg), null);
  assert.equal(planConfig().chargeMode, 'live', 'em produção a mensalidade é sempre Pix real');

  // um lojista não liga o plano criando cobrança com os metadados do plano na própria conta
  const luKey = generateApiKey('test');
  await store.createApiKey({ id: newId('key'), merchantId: mid, mode: 'test', hash: hashKey(luKey), prefix: '' });
  const before = store.merchants.get(mid)!.planExpiresAt;
  const own = await app.request('/v1/pix/charges', { method: 'POST', headers: { Authorization: `Bearer ${luKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 5000, metadata: planChargeMeta(mid, cfg) }) });
  const ownId = ((await own.json()) as any).data.id;
  await app.request(`/v1/pix/charges/${ownId}/simulate-payment`, { method: 'POST', headers: { Authorization: `Bearer ${luKey}` } });
  assert.equal(store.merchants.get(mid)!.planExpiresAt, before, 'cobrança na conta do próprio lojista não liga plano');
  console.log('✔ Segurança: só Pix pago na conta da Vertal, no modo certo e no valor do plano liga o plano');
}

// ---------- Dono e conta que recebe ----------
{
  const r = await new Client().post('/app/api/plan/subscribe');
  assert.equal(r.status, 401, 'sem sessão');
}

// ---------- Sem PLAN_BILLING_MERCHANT_ID: assinatura desligada ----------
{
  const s2 = new MemoryStore();
  const app2 = createApp(s2, { rateLimitPerSecond: 1_000_000, plan: { billingMerchantId: '' } });
  let cookie = '', csrf = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await app2.request(path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.78', ...(cookie ? { Cookie: cookie } : {}), ...(csrf && method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const m = /__Host-mp_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? ''); if (m) cookie = `__Host-mp_session=${m[1]}`;
    const j: any = await res.json().catch(() => null); if (j?.data?.csrf) csrf = j.data.csrf;
    return { status: res.status, body: j };
  };
  await req('POST', '/app/api/signup', { name: 'Loja Dois', email: 'dois@exemplo.com', password: 'senha-da-dois-1', taxId: '529.982.247-25' });
  await req('GET', '/app/api/me');
  let r = await req('GET', '/app/api/plan');
  assert.equal(r.body.data.available, false);
  r = await req('POST', '/app/api/plan/subscribe');
  assert.equal(r.status, 503); assert.match(r.body.error, /ainda não está liberado/);
  console.log('✔ Sem a conta que recebe configurada, o botão responde que o plano ainda não está liberado');
}

console.log('\n🎯 Plano R$ 50: todos os testes passaram');

