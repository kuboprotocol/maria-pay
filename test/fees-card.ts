import assert from 'node:assert/strict';
const { FEES, feeFor, cardRate, cardFeeFor, cardMarkup, isCardCapture, feeTable, feeTierOf, tierOrDefault } = await import('../src/fees.js');
const { MemoryStore } = await import('../src/store.js');
const { adminRoutes } = await import('../src/admin.js');

// Faixa plataforma (Donas / Dona Maria Pix, Splittpeças, apps Vertal): taxa cheia
assert.equal(FEES.pix, 49); assert.equal(FEES.boleto, 525);
assert.equal(feeFor('pix'), 49); assert.equal(feeFor('pix', 'platform'), 49); assert.equal(feeFor('boleto', 'platform'), 525);
assert.ok(Math.abs(cardRate(1) - 0.0588) < 1e-9, 'à vista 4,20% + 40% = 5,88%');
assert.ok(Math.abs(cardRate(12) - 0.23324) < 1e-9, '12x 16,66% + 40% = 23,324%');
assert.equal(cardFeeFor(10000, 1), 588);
assert.equal(cardFeeFor(10000, 12), 2333);
assert.equal(cardFeeFor(10000, 0), 588); assert.equal(cardFeeFor(10000, 20), 2333);

// Faixa developer (API key própria): 50% off na parte Vertal
assert.equal(feeFor('pix', 'developer'), 25, 'R$ 0,49 / 2 = 0,245 → 0,25 (meio centavo para cima)');
assert.equal(feeFor('boleto', 'developer'), 315, 'boleto developer: R$ 3,15 fixo');
assert.ok(Math.abs(cardMarkup('developer') - 0.20) < 1e-12);
assert.ok(Math.abs(cardRate(1, 'developer') - 0.0504) < 1e-9, 'à vista 4,20% + 20% = 5,04%');
assert.ok(Math.abs(cardRate(12, 'developer') - 0.19992) < 1e-9, '12x 16,66% + 20% = 19,992%');
assert.equal(cardFeeFor(10000, 1, 'developer'), 504);
assert.equal(cardFeeFor(10000, 12, 'developer'), 2000);

assert.ok(isCardCapture('credit_card') && !isCardCapture('pix') && !isCardCapture(undefined));
const t = feeTable();
assert.ok(t.some(f => f.method === 'credit_card' && f.feeFormatted === '5,88%' && f.developerFeeFormatted === '5,04%'));
assert.ok(t.some(f => f.method === 'pix' && f.fee === 49 && f.developerFee === 25 && f.provider === 'InfinitePay'));
assert.ok(t.some(f => f.method === 'boleto' && f.fee === 525 && f.developerFee === 315 && f.provider === 'Woovi'));
assert.equal(t.filter(f => f.method.startsWith('credit_card')).length, 12);
assert.ok(!t.some(f => /debit/.test(f.method)), 'sem débito');

// Faixa por lojista
assert.equal(tierOrDefault(undefined), 'platform'); assert.equal(tierOrDefault('developer'), 'developer'); assert.equal(tierOrDefault('x'), 'platform');
const store = new MemoryStore();
await store.createMerchant({ id: 'mer_old', name: 'Antiga', webhookUrl: null, webhookSecret: 's' });
assert.equal(await feeTierOf(store, 'mer_old'), 'platform', 'sem faixa = plataforma (taxa cheia)');
assert.equal(await feeTierOf(store, 'mer_nao_existe'), 'platform');
const admin = adminRoutes(store, 'tok');
const H = { Authorization: 'Bearer tok', 'Content-Type': 'application/json' };
let r = await admin.request('/merchants', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Dona Lourdes', live: false }) });
let j: any = await r.json();
assert.equal(r.status, 201); assert.equal(j.data.feeTier, 'platform', 'lojista criado pelo admin = plataforma');
assert.equal(await feeTierOf(store, j.data.merchantId), 'platform');
r = await admin.request(`/merchants/${j.data.merchantId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ feeTier: 'developer' }) });
assert.equal(r.status, 200); assert.equal(((await r.json()) as any).data.feeTier, 'developer');
assert.equal(await feeTierOf(store, j.data.merchantId), 'developer');
r = await admin.request(`/merchants/${j.data.merchantId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ feeTier: 'gratis' }) });
assert.equal(r.status, 400);
r = await admin.request('/merchants', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Dev Externo', live: false, feeTier: 'developer' }) });
j = await r.json(); assert.equal(j.data.feeTier, 'developer');

// Faixa owner (loja do dono): Pix R$ 0,00; boleto e cartão = plataforma
assert.equal(feeFor('pix', 'owner'), 0); assert.equal(feeFor('boleto', 'owner'), 525);
assert.ok(Math.abs(cardRate(1, 'owner') - 0.0588) < 1e-9); assert.equal(cardFeeFor(10000, 1, 'owner'), 588);
assert.equal(tierOrDefault('owner'), 'owner'); assert.equal(tierOrDefault('xyz'), 'platform');
r = await admin.request(`/merchants/${j.data.merchantId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ feeTier: 'owner' }) });
assert.equal(r.status, 200); assert.equal(((await r.json()) as any).data.feeTier, 'owner');
assert.equal(await feeTierOf(store, j.data.merchantId), 'owner');
// Aprovação para produção (liveApproved): liga, desliga; chave emitida pelo admin volta com keyId e pode ser revogada
{
  const id = j.data.merchantId;
  assert.equal((await store.getMerchant(id))?.liveApprovedAt ?? null, null, 'loja nova não aprovada');
  let a = await admin.request(`/merchants/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ liveApproved: true }) });
  let aj: any = await a.json();
  assert.equal(a.status, 200); assert.equal(aj.data.liveApproved, true); assert.equal(aj.data.feeTier, 'owner', 'aprovar não muda a faixa');
  assert.ok((await store.getMerchant(id))?.liveApprovedAt instanceof Date);
  a = await admin.request(`/merchants/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ liveApproved: 'sim' }) });
  assert.equal(a.status, 400);
  a = await admin.request(`/merchants/${id}/keys?mode=live`, { method: 'POST', headers: H, body: '{}' });
  aj = await a.json();
  assert.equal(a.status, 201); assert.match(aj.data.apiKey, /^sp_live_/); assert.match(aj.data.keyId, /^key_/);
  assert.ok(await store.findApiKey((await import('../src/ids.js')).hashKey(aj.data.apiKey)));
  a = await admin.request(`/merchants/${id}/keys/${aj.data.keyId}/revoke`, { method: 'POST', headers: H });
  assert.equal(a.status, 200);
  assert.equal(await store.findApiKey((await import('../src/ids.js')).hashKey(aj.data.apiKey)), null, 'chave revogada não autentica');
  a = await admin.request(`/merchants/${id}/keys/${aj.data.keyId}/revoke`, { method: 'POST', headers: H });
  assert.equal(a.status, 404);
  a = await admin.request(`/merchants/mer_outra/keys/${aj.data.keyId}/revoke`, { method: 'POST', headers: { Authorization: 'Bearer errado' } });
  assert.equal(a.status, 403);
  a = await admin.request(`/merchants/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ liveApproved: false }) });
  assert.equal(((await a.json()) as any).data.liveApproved, false);
  assert.equal((await store.getMerchant(id))?.liveApprovedAt, null);
  console.log('✔ admin: aprovação para produção liga/desliga; chave do admin com keyId e revogação');
}
r = await admin.request('/merchants/lookup?email=ninguem@exemplo.com', { headers: H });
assert.equal(r.status, 200); assert.deepEqual(((await r.json()) as any).data, []);

console.log('✔ taxas: plataforma Pix R$ 0,49 / cartão +40%; developer Pix R$ 0,25 / cartão +20%; boleto R$ 5,25 / R$ 3,15; faixa por lojista');
