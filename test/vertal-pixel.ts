// Pixel do Vertal DePIN (vertal.js) na Dona Maria Pay: desligado por padrão; ligado manda só eventos sem dado pessoal.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { createPixel, payload } from '../src/vertal-pixel.js';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const ON = {
  VERTAL_PIXEL_ENABLED: 'true',
  VERTAL_JS_SRC: 'https://vertal-depin-gateway-production.up.railway.app/sdk/v1/vertal.js',
  VERTAL_PIXEL_LEGAL_BASIS: 'termos-2026-12',
  VERTAL_PIXEL_SERVER_TOKEN: 'tok-0123456789abcdefghijklmnop',
} as unknown as NodeJS.ProcessEnv;

// ---------- desligado por padrão ----------
assert.equal(createPixel({} as NodeJS.ProcessEnv).on, false);
assert.equal(createPixel({ ...ON, VERTAL_PIXEL_LEGAL_BASIS: '' }).on, false, 'sem base legal não liga');
assert.equal(createPixel({ ...ON, VERTAL_JS_SRC: 'http://x/sdk/v1/vertal.js' }).on, false, 'só https');
assert.equal(createPixel({} as NodeJS.ProcessEnv).snippet(), '');

// ---------- payload: estilo Conversions API, sem dado pessoal ----------
assert.deepEqual(payload('maria-pay', 'Purchase', { merchantId: 'mer_1', eventId: 'pay_chg_1', valueCents: 2500, paymentMethod: 'pix', status: 'test', contentType: 'charge', now: 1_764_500_000_000 }), {
  event_name: 'Purchase', event_id: 'pay_chg_1', event_time: 1_764_500_000, action_source: 'system_generated',
  user_data: { external_id: sha('maria-pay:mer_1') },
  custom_data: { value: 25, currency: 'BRL', payment_method: 'pix', status: 'test', content_type: 'charge' },
});

// ---------- fluxo do app com pixel ligado ----------
const sent: any[] = [];
const fakeFetch = (async (url: string, init: RequestInit) => {
  assert.equal(url, 'https://vertal-depin-gateway-production.up.railway.app/v1/pixel/server');
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer tok-0123456789abcdefghijklmnop');
  sent.push(...JSON.parse(String(init.body)).data);
  return new Response('{}', { status: 200 });
}) as unknown as typeof fetch;
const store = new MemoryStore();
const app = createApp(store, { rateLimitPerSecond: 1_000_000, allowInsecureWebhooks: true, pixel: createPixel(ON, fakeFetch) });

let cookie = '', csrf = '';
const req = async (method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.90' };
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const m = /__Host-mp_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
  if (m) cookie = `__Host-mp_session=${m[1]}`;
  const text = await res.text();
  let j: any = text; try { j = JSON.parse(text); } catch { /* html */ }
  if (j?.data?.csrf) csrf = j.data.csrf;
  return { status: res.status, body: j };
};
const tick = () => new Promise(r => setTimeout(r, 20));

const html = await req('GET', '/app');
assert.match(html.body, /\/sdk\/v1\/vertal\.js/);
assert.match(html.body, /appId:"maria-pay",version:"v1",pixel:true/);
assert.ok(html.body.indexOf('vertal.js') < html.body.indexOf('</body>'));

let r = await req('POST', '/app/api/signup', { name: 'Doces da Bia', email: 'bia@exemplo.com', password: 'senha-da-bia-1', taxId: '529.982.247-25' });
assert.equal(r.status, 201, JSON.stringify(r.body));
const merchantId = r.body.data.merchant.id;
const me = await req('GET', '/app/api/me');
assert.equal(me.body.data.vertal.external_id, sha(`maria-pay:${merchantId}`));

r = await req('POST', '/app/api/charges', { method: 'PIX', amount: 2500, description: 'Bolo de cenoura', customer: { name: 'Maria Silva', taxId: '529.982.247-25' } });
assert.equal(r.status, 201, JSON.stringify(r.body));
const chargeId = r.body.data.id;
r = await req('POST', `/app/api/charges/${chargeId}/simulate-payment`);
assert.equal(r.body.data.status, 'PAID');
await req('POST', '/app/api/logout');
cookie = ''; csrf = '';
r = await req('POST', '/app/api/login', { email: 'bia@exemplo.com', password: 'senha-da-bia-1' });
assert.equal(r.status, 200);
await tick();

assert.deepEqual(sent.map(e => e.event_name), ['CompleteRegistration', 'InitiateCheckout', 'Purchase', 'Login']);
assert.ok(sent.every(e => e.user_data.external_id === sha(`maria-pay:${merchantId}`)));
assert.equal(sent[1].event_id, `ic_${chargeId}`);
assert.equal(sent[2].event_id, `pay_${chargeId}`);
assert.deepEqual(sent[2].custom_data, { value: 25, currency: 'BRL', payment_method: 'pix', status: 'test', content_type: 'charge' });
const all = JSON.stringify(sent);
for (const secret of [merchantId, 'bia@exemplo.com', '52998224725', '529.982.247-25', 'Maria Silva', 'Bolo de cenoura', 'senha-da-bia-1']) {
  assert.ok(!all.includes(secret), `não pode sair: ${secret}`);
}

// ---------- desligado: HTML sem script e nada enviado ----------
const quiet: any[] = [];
const off = createApp(new MemoryStore(), { rateLimitPerSecond: 1_000_000, pixel: createPixel({} as NodeJS.ProcessEnv, (async () => { quiet.push(1); return new Response('{}'); }) as unknown as typeof fetch) });
const offHtml = await (await off.request('/app')).text();
assert.ok(!offHtml.includes('vertal.js'));
assert.equal(quiet.length, 0);

console.log('vertal-pixel: ok');
