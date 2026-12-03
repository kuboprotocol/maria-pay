import { createPublicKey, createVerify } from 'node:crypto';
import { addMonths, barcodeToLine, BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE, isValidBarcode, minInstallment, splitInstallments } from '../boleto.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { decodePem } from './cora.js';
import type { BoletoCustomer, BoletoInput, BoletoProvider, BoletoResult, PixProvider } from './types.js';

/**
 * Woovi (antiga OpenPix), instituição de pagamento. Autenticação só com o AppID no header Authorization (sem OAuth,
 * sem certificado). Valores em centavos. Docs: https://developers.woovi.com/ · OpenAPI: https://api.woovi.com/api/openapi.json
 *
 * Pix: POST /api/v1/charge (correlationID = txid da Dona Maria Pay), consulta e exclusão por /api/v1/charge/:correlationID.
 * Boleto: a mesma rota com type BOLETO; o boleto já sai com Pix. Precisa estar liberado na conta pela Woovi.
 * Reembolso: POST /api/v1/charge/:correlationID/refund (valor total).
 * Webhook: OPENPIX:CHARGE_COMPLETED, assinado em x-webhook-signature (RSA-SHA256, base64, chave pública da Woovi).
 * A Dona Maria Pay confere a assinatura e ainda consulta a cobrança antes de dar baixa.
 */

export const WOOVI_BASE_URL = {
  sandbox: 'https://api.woovi-sandbox.com',
  production: 'https://api.woovi.com',
} as const;

/**
 * Chaves públicas que assinam os webhooks (x-webhook-signature). Publicadas em
 * https://developers.woovi.com/docs/webhook/seguranca/webhook-public-keys e em GET /api/v1/webhook/public-keys
 * de cada ambiente. Se a Woovi trocar a chave, a Dona Maria Pay busca a lista nova nesse endpoint (cache de 1 h).
 */
export const WOOVI_WEBHOOK_PUBLIC_KEYS = {
  production: [
    '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC/+NtIkjzevvqD+I3MMv3bLXDt\npvxBjY4BsRrSdca3rtAwMcRYYvxSnd7jagVLpctMiOxQO8ieUCKLSWHpsMAjO/zZ\nWMKbqoG8MNpi/u3fp6zz0mcHCOSqYsPUUG19buW8bis5ZZ2IZgBObWSpTvJ0cnj6\nHKBAA82Jln+lGwS1MwIDAQAB\n-----END PUBLIC KEY-----\n',
  ],
  sandbox: [
    '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoZwBaFwmstKqy9VAqqxi\nSbCWgJR3dd5CTtDi6Fwthtd2owFkZIMqTqKg3Bq5ExjuOxE+v/1gIWFqR9jNjbtY\numwPq+wXQhvx9TrQgrrFMVZ6tMPcwzj8Nknw182N/HMIQsV6B+8JWWzf/cN4ZZVS\nsRZfQvoVgFM7PSvSvc/h6v0X2Lkzjypvw7ZRkfxoc+z7B0p3vdQmLSKxPRpLzdLL\nVlJ+CJA2aATKVQR5feiuWHKdOlvCT7IRhal0hxUAjc7rxho5eHgaxWO5rITke8wS\nIjYIpuw38vMobYSxXb6iuj5Zrjpe2GV8vwuGud8H2dngYhkqbGuY5f4j1kfcN7gC\n8QIDAQAB\n-----END PUBLIC KEY-----\n',
  ],
} as const;

/** Eventos cadastrados por `npm run woovi:webhook`. Pix e boleto pagos chegam no mesmo evento. */
export const WOOVI_WEBHOOK_EVENTS = ['OPENPIX:CHARGE_COMPLETED'] as const;

/** A Woovi exige no mínimo 5 minutos de expiração na cobrança Pix. */
export const WOOVI_MIN_EXPIRES_IN = 300;

export type WooviEnv = 'sandbox' | 'production';
export type WooviFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export interface WooviClient {
  env: WooviEnv;
  /** chamada autenticada (header Authorization: AppID) */
  call(method: string, path: string, body?: unknown): Promise<any>;
  /** chaves públicas dos webhooks: as da variável WOOVI_WEBHOOK_PUBLIC_KEY, as conhecidas e, se pedir refresh, as do endpoint público */
  publicKeys(refresh?: boolean): Promise<string[]>;
}

const defaultFetch: WooviFetch = async (url, init) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  return { status: res.status, text: () => res.text() };
};

export function wooviClient(opts: { fetch?: WooviFetch; env?: WooviEnv; baseUrl?: string; appId?: string } = {}): WooviClient {
  const env = opts.env ?? config.woovi.env;
  const base = (opts.baseUrl ?? WOOVI_BASE_URL[env]).replace(/\/$/, '');
  const doFetch = opts.fetch ?? defaultFetch;
  const appId = () => {
    const id = opts.appId ?? config.woovi.appId;
    if (!id) throw new Error('Woovi: defina WOOVI_APP_ID (API/Plugins > sua API > AppID)');
    return id;
  };
  let fetched: { keys: string[]; at: number } | null = null;

  async function call(method: string, path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = { Authorization: appId(), Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await doFetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (res.status >= 400) {
      let detail = text;
      try { const j = JSON.parse(text); detail = j.error ?? j.message ?? text; } catch { /* corpo vazio ou HTML */ }
      const err = new Error(`Woovi ${method} ${path}: ${res.status} ${String(detail).slice(0, 300)}`) as Error & { status?: number; detail?: string };
      err.status = res.status; err.detail = String(detail).slice(0, 300);
      throw err;
    }
    try { return text ? JSON.parse(text) : {}; } catch { throw new Error(`Woovi ${method} ${path}: resposta inesperada (${res.status})`); }
  }

  async function publicKeys(refresh = false): Promise<string[]> {
    const own = config.woovi.webhookPublicKey ? [decodePem(config.woovi.webhookPublicKey)] : [];
    const known = [...own, ...WOOVI_WEBHOOK_PUBLIC_KEYS[env]];
    if (!refresh) return known;
    if (!fetched || Date.now() - fetched.at > 3_600_000) {
      try {
        const res = await doFetch(`${base}/api/v1/webhook/public-keys`, { method: 'GET', headers: { Accept: 'application/json' } });
        const j = JSON.parse(await res.text()) as { public_keys?: { key?: string }[] };
        fetched = { keys: (j.public_keys ?? []).map(k => k.key ?? '').filter(Boolean), at: Date.now() };
      } catch { fetched = { keys: [], at: Date.now() }; }
    }
    return [...known, ...fetched.keys.filter(k => !known.includes(k))];
  }

  return { env, call, publicKeys };
}

/** Confere x-webhook-signature = base64(RSA-SHA256(corpo cru)) com qualquer uma das chaves (rotação: aceita as antigas e as novas). */
export function verifyWooviSignature(rawBody: string, signature: string, keys: string[]): boolean {
  if (!signature) return false;
  return keys.some(k => {
    try {
      const v = createVerify('sha256');
      v.update(Buffer.from(rawBody, 'utf8'));
      v.end();
      return v.verify(createPublicKey(k), signature, 'base64');
    } catch { return false; }
  });
}

/** Busca as chaves no endpoint público só se as conhecidas não validarem (a Woovi trocou a chave). */
export async function verifyWooviWebhook(rawBody: string, signature: string, client: WooviClient): Promise<boolean> {
  if (verifyWooviSignature(rawBody, signature, await client.publicKeys())) return true;
  return verifyWooviSignature(rawBody, signature, await client.publicKeys(true));
}

/** Erros 400 da Woovi voltam ao lojista como 400 com a mensagem dela; o resto vira erro interno. */
function rethrow(e: unknown, what: string): never {
  const err = e as Error & { status?: number; detail?: string };
  if (err.status === 400 || err.status === 422) throw new HttpError(400, `A Woovi recusou ${what}: ${err.detail || 'dados inválidos'}`);
  throw err;
}

const digits = (v?: string | null) => (v ?? '').replace(/\D/g, '');
const enc = encodeURIComponent;

/** Cliente da cobrança Pix: opcional na Woovi, mas se for enviado precisa de nome + (CPF/CNPJ, e-mail ou telefone). */
function pixCustomer(p?: { name?: string; taxId?: string; email?: string }) {
  if (!p?.name?.trim()) return undefined;
  const doc = digits(p.taxId);
  const c: Record<string, string> = { name: p.name.trim().slice(0, 200) };
  if (doc.length === 11 || doc.length === 14) c.taxID = doc;
  if (p.email) c.email = p.email;
  return c.taxID || c.email ? c : undefined;
}

/** Consulta da cobrança (aceita o correlationID). */
async function chargeStatus(client: WooviClient, correlationID: string) {
  const r = await client.call('GET', `/api/v1/charge/${enc(correlationID)}`);
  return r.charge ?? r;
}

/** O endToEndId do Pix sai das transações da cobrança (a consulta da cobrança não traz). */
async function endToEndOf(client: WooviClient, correlationID: string): Promise<string | undefined> {
  const t = await client.call('GET', `/api/v1/transaction?charge=${enc(correlationID)}`).catch(() => null);
  const list: any[] = t?.transactions ?? [];
  return (list.find(x => x.endToEndId && (x.type ?? 'PAYMENT') === 'PAYMENT') ?? list.find(x => x.endToEndId))?.endToEndId;
}

/** Sandbox: paga a cobrança pelo endpoint de teste (GET /openpix/testing?transactionID=...). */
async function payInSandbox(client: WooviClient, correlationID: string) {
  const ch = await chargeStatus(client, correlationID);
  const tx = ch.paymentMethods?.pix?.transactionID ?? ch.transactionID ?? ch.identifier;
  if (!tx) throw new Error('Woovi: cobrança sem transactionID para o pagamento de teste');
  await client.call('GET', `/openpix/testing?transactionID=${enc(tx)}`);
}

export function wooviPixProvider(client: WooviClient = wooviClient()): PixProvider {
  return {
    name: 'woovi',
    txidLength: 32, // vira o correlationID da Woovi
    refundByTxid: true, // o reembolso vai pela cobrança (correlationID), não precisa do endToEndId
    async createCharge({ txid, amountCents, description, expiresIn, payer }) {
      const body: any = { correlationID: txid, value: amountCents, expiresIn: Math.max(WOOVI_MIN_EXPIRES_IN, expiresIn) };
      if (description) body.comment = description.slice(0, 140);
      const customer = pixCustomer(payer);
      if (customer) body.customer = customer;
      let r: any;
      try { r = await client.call('POST', '/api/v1/charge?return_existing=true', body); } catch (e) { rethrow(e, 'o Pix'); }
      const brCode = r.brCode ?? r.charge?.brCode ?? r.charge?.paymentMethods?.pix?.brCode;
      if (!brCode) throw new Error('A Woovi não devolveu o Pix copia e cola. Confira se a conta tem uma conta bancária padrão ativa.');
      return { brCode };
    },
    async getStatus(txid) {
      const ch = await chargeStatus(client, txid);
      if (ch.status !== 'COMPLETED') return { paid: false };
      return { paid: true, endToEndId: await endToEndOf(client, txid) };
    },
    async cancel(txid) {
      await client.call('DELETE', `/api/v1/charge/${enc(txid)}`);
    },
    // valor total; correlationID do reembolso = id do reembolso na Dona Maria Pay (idempotente na Woovi)
    async refund({ txid, endToEndId, refundId, amountCents, reason }) {
      const comment = reason ? { comment: reason.slice(0, 140) } : {};
      let r: any;
      try {
        r = txid
          ? await client.call('POST', `/api/v1/charge/${enc(txid)}/refund`, { correlationID: refundId, value: amountCents, ...comment })
          : await client.call('POST', '/api/v1/refund', { transactionEndToEndId: endToEndId, correlationID: refundId, value: amountCents, ...comment });
      } catch (e) { rethrow(e, 'o reembolso'); }
      const ref = r.refund ?? r;
      if (ref.status === 'REJECTED' || ref.status === 'NOT_ACCOMPLISHED') throw new Error(`A Woovi recusou o reembolso: ${ref.status}`);
      return { providerId: String(ref.endToEndId ?? ref.refundId ?? ref.correlationID ?? refundId), status: ref.status === 'CONFIRMED' || ref.status === 'REFUNDED' ? 'COMPLETE' : 'PROCESSING' };
    },
    ...(client.env === 'sandbox' ? { simulatePayment: (txid: string) => payInSandbox(client, txid) } : {}),
  };
}

/** Cliente do boleto: a Woovi exige nome, CPF/CNPJ e endereço completo (rua, número, CEP, bairro, cidade e UF). */
function boletoCustomer(c: BoletoCustomer) {
  const a = c.address;
  const cep = digits(a?.zipCode);
  if (!a || cep.length !== 8 || !a.street?.trim() || !a.number || !a.neighborhood?.trim() || !a.city?.trim() || !/^[A-Za-z]{2}$/.test(a.state?.trim() ?? '')) {
    throw new HttpError(400, 'A Woovi exige o endereço completo do pagador para emitir boleto. Envie customer.address com zipCode, street, number, neighborhood, city e state.');
  }
  const phone = digits(c.cellphone);
  return {
    name: c.name.trim().slice(0, 200),
    taxID: digits(c.taxId),
    ...(c.email ? { email: c.email } : {}),
    ...(phone.length >= 10 ? { phone: phone.length <= 11 ? `55${phone}` : phone } : {}),
    address: {
      zipcode: cep, street: a.street.trim(), number: String(a.number), neighborhood: a.neighborhood.trim(),
      city: a.city.trim(), state: a.state.trim().toUpperCase(), ...(a.complement ? { complement: a.complement } : {}), country: 'BR',
    },
  };
}

const BOLETO_PAID = ['COMPLETED', 'SETTLED'];

function boletoResult(r: any, correlationID: string, amount: number, dueDate: string): BoletoResult {
  const ch = r.charge ?? r;
  const b = ch.paymentMethods?.boleto ?? {};
  const barcode = digits(b.boletoBarcode);
  return {
    providerChargeId: correlationID,
    amount: ch.value ? Number(ch.value) : amount,
    dueDate,
    barcode,
    digitableLine: isValidBarcode(barcode) ? barcodeToLine(barcode) : digits(b.boletoDigitable),
    pdfUrl: null, // a Dona Maria Pay mostra linha digitável e Pix na própria página /pay/:id
    brCode: ch.paymentMethods?.pix?.brCode ?? ch.brCode ?? r.brCode ?? null,
  };
}

/** Boleto com Pix pela Woovi: POST /api/v1/charge com type BOLETO. */
export function wooviBoletoProvider(client: WooviClient = wooviClient()): BoletoProvider {
  async function issue(i: Pick<BoletoInput, 'customId' | 'amountCents' | 'dueDate' | 'description' | 'finePercent' | 'interestMonthly'> & { customer: BoletoCustomer }) {
    if (i.amountCents < BOLETO_MIN_CENTS) throw new HttpError(400, `${BOLETO_MIN_MESSAGE}.`);
    const customer = boletoCustomer(i.customer);
    const correlationID = i.customId;
    const body: any = {
      correlationID, value: i.amountCents, type: 'BOLETO', comment: i.description.slice(0, 140),
      dueDate: `${i.dueDate}T12:00:00.000Z`, // meio-dia UTC = mesma data em Brasília
      daysAfterDueDate: Math.max(1, config.boletoGraceDays),
      customer,
    };
    // basis points: multa em % (uma vez), juros em % ao dia (a Dona Maria Pay recebe % ao mês)
    if (i.finePercent) body.fines = { value: Math.round(i.finePercent * 100) };
    if (i.interestMonthly) body.interests = { value: Math.max(1, Math.round((i.interestMonthly * 100) / 30)) };
    let r: any;
    try { r = await client.call('POST', '/api/v1/charge?return_existing=true', body); } catch (e) { rethrow(e, 'o boleto'); }
    const res = boletoResult(r, correlationID, i.amountCents, i.dueDate);
    if (!res.barcode) console.warn(`[woovi] boleto ${correlationID} sem código de barras na criação; completa na próxima consulta`);
    return res;
  }

  return {
    name: 'woovi',
    createBoleto: i => issue(i),
    async createCarnet(i) {
      if (minInstallment(i.totalCents, i.installments) < BOLETO_MIN_CENTS) throw new HttpError(400, `${BOLETO_MIN_MESSAGE}: cada parcela do carnê precisa ser de no mínimo R$ 10,00.`);
      const parts = splitInstallments(i.totalCents, i.installments);
      const parcels: BoletoResult[] = [];
      for (const [n, amount] of parts.entries()) {
        parcels.push(await issue({ ...i, customId: `${i.customId}-p${n + 1}`, amountCents: amount, dueDate: addMonths(i.firstDueDate, n), description: `${i.description} (${n + 1}/${parts.length})` }));
      }
      return { carnetId: i.customId, pdfUrl: null, parcels };
    },
    async getStatus(id) {
      const ch = await chargeStatus(client, id);
      return { paid: ch.status === 'COMPLETED' || BOLETO_PAID.includes(ch.paymentMethods?.boleto?.status) };
    },
    async getBoleto(id) {
      const r = await client.call('GET', `/api/v1/charge/${enc(id)}`);
      const res = boletoResult(r, id, 0, '');
      return res.barcode ? res : null;
    },
    async cancel(id) {
      await client.call('DELETE', `/api/v1/charge/${enc(id)}`);
    },
    ...(client.env === 'sandbox' ? { simulatePayment: (id: string) => payInSandbox(client, id) } : {}),
  };
}

/**
 * Cadastra o webhook da Dona Maria Pay na Woovi (POST /api/v1/webhook), um por evento.
 * Idempotente: lista os webhooks da URL (GET /api/v1/webhook?url=) e só cria o evento que falta.
 */
export async function registerWooviWebhook(url: string, client: WooviClient = wooviClient(), events: readonly string[] = WOOVI_WEBHOOK_EVENTS) {
  const existing: any[] = (await client.call('GET', `/api/v1/webhook?url=${enc(url)}`))?.webhooks ?? [];
  const created: string[] = [];
  for (const event of events) {
    if (existing.some(w => w.url === url && w.event === event && w.isActive !== false)) continue;
    await client.call('POST', '/api/v1/webhook', { webhook: { name: `Dona Maria Pay ${event}`, event, url, isActive: true } });
    created.push(event);
  }
  return { url, created, alreadyRegistered: events.filter(e => !created.includes(e)) };
}
