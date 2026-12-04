import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent, fetch as undiciFetch } from 'undici';
import { addMonths, barcodeToLine, BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE, isValidBarcode, splitInstallments } from '../boleto.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import type { BoletoCustomer, BoletoInput, BoletoProvider, BoletoResult, PixProvider } from './types.js';

/**
 * Cora, modalidade Integração Direta: client_credentials com client_id + certificado + chave privada (mTLS).
 * Docs: https://developers.cora.com.br/docs/client-credentials-int-direta
 *
 * Pix e boleto são "invoices" (POST /v2/invoices). A Cora não assina os webhooks: a notificação chega sem corpo,
 * só com headers, então a Dona Maria Pay usa um token secreto na URL e sempre consulta a fatura de novo antes de marcar como paga.
 */

export const CORA_BASE_URL = {
  stage: 'https://matls-clients.api.stage.cora.com.br',
  production: 'https://matls-clients.api.cora.com.br',
} as const;

/** Mínimo da Cora para boleto e QR Code Pix: R$ 5,00. */
export const CORA_MIN_AMOUNT = 500;

export type CoraFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export interface CoraClient {
  env: 'stage' | 'production';
  call(method: string, path: string, body?: unknown, opts?: { idempotencyKey?: string }): Promise<any>;
}

/** PEM a partir de base64 (o formato que cabe numa variável do Railway) ou do próprio PEM colado. */
export function decodePem(value: string): string {
  const v = value.trim();
  if (v.includes('-----BEGIN')) return v.replace(/\\n/g, '\n');
  return Buffer.from(v, 'base64').toString('utf8');
}

function tlsMaterial() {
  const c = config.cora;
  const cert = c.certBase64 ? decodePem(c.certBase64) : c.certPath ? readFileSync(c.certPath, 'utf8') : '';
  const key = c.keyBase64 ? decodePem(c.keyBase64) : c.keyPath ? readFileSync(c.keyPath, 'utf8') : '';
  if (!c.clientId || !cert || !key) throw new Error('Cora: defina CORA_CLIENT_ID, CORA_CERT_BASE64 e CORA_KEY_BASE64');
  return { cert, key };
}

/** fetch com o certificado do cliente (mTLS) em todas as chamadas, inclusive na do token. */
function mtlsFetch(): CoraFetch {
  let agent: Agent | null = null;
  return async (url, init) => {
    agent ??= new Agent({ connect: tlsMaterial() });
    const res = await undiciFetch(url, { ...init, dispatcher: agent });
    return { status: res.status, text: () => res.text() };
  };
}

export function coraClient(opts: { fetch?: CoraFetch; env?: 'stage' | 'production'; baseUrl?: string } = {}): CoraClient {
  const env = opts.env ?? config.cora.env;
  const base = (opts.baseUrl ?? CORA_BASE_URL[env]).replace(/\/$/, '');
  const doFetch = opts.fetch ?? mtlsFetch();
  let token: { value: string; exp: number } | null = null;
  let pending: Promise<string> | null = null;

  // token vale 24 h; renova um minuto antes e nunca pede dois ao mesmo tempo
  async function auth(): Promise<string> {
    if (token && token.exp > Date.now() + 60_000) return token.value;
    pending ??= (async () => {
      const res = await doFetch(`${base}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.cora.clientId }).toString(),
      });
      const text = await res.text();
      if (res.status !== 200) throw new Error(`Cora auth falhou: ${res.status} ${text}`);
      const j = JSON.parse(text) as { access_token: string; expires_in?: number };
      token = { value: j.access_token, exp: Date.now() + (j.expires_in ?? 86_400) * 1000 };
      return token.value;
    })().finally(() => { pending = null; });
    return pending;
  }

  async function call(method: string, path: string, body?: unknown, o: { idempotencyKey?: string } = {}, retried = false): Promise<any> {
    const headers: Record<string, string> = { Authorization: `Bearer ${await auth()}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (o.idempotencyKey) headers['Idempotency-Key'] = o.idempotencyKey;
    const res = await doFetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (res.status === 401 && !retried) { token = null; return call(method, path, body, o, true); }
    if (res.status >= 400) {
      let detail = text;
      try {
        const j = JSON.parse(text);
        detail = [j.message, ...(j.errors ?? []).map((e: any) => `${e.code}: ${e.message}`)].filter(Boolean).join('; ') || j.code || text;
      } catch { /* corpo vazio ou texto */ }
      const err = new Error(`Cora ${method} ${path}: ${res.status} ${detail}`) as Error & { status?: number; detail?: string };
      err.status = res.status; err.detail = detail;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  }

  return { env, call: (m, p, b, o) => call(m, p, b, o) };
}

/** Erros de validação da Cora (400/422) voltam ao lojista como 400; o resto vira erro interno. */
function rethrow(e: unknown, what: string): never {
  const err = e as Error & { status?: number; detail?: string };
  if (err.status === 400 || err.status === 422) throw new HttpError(400, `A Cora recusou ${what}: ${err.detail || 'dados inválidos'}`);
  throw err;
}

const digits = (v?: string) => (v ?? '').replace(/\D/g, '');

/** Data (YYYY-MM-DD) em São Paulo, daqui a `seconds` segundos. */
export const dateInSP = (seconds = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + seconds * 1000));

function customerOf(c: { name?: string; taxId?: string; email?: string }) {
  const doc = digits(c.taxId);
  return {
    name: (c.name ?? '').trim().slice(0, 60),
    ...(c.email ? { email: c.email.slice(0, 60) } : {}),
    document: { identity: doc, type: doc.length === 11 ? 'CPF' : 'CNPJ' },
  };
}

const isPaid = (inv: any) => inv?.status === 'PAID';

const boletoResult = (inv: any, amount: number, dueDate: string): BoletoResult => {
  const slip = inv.payment_options?.bank_slip ?? {};
  const barcode = digits(slip.barcode);
  return {
    providerChargeId: String(inv.id),
    amount: Number(inv.total_amount ?? amount),
    dueDate: inv.payment_terms?.due_date ?? dueDate,
    barcode,
    digitableLine: isValidBarcode(barcode) ? barcodeToLine(barcode) : String(slip.digitable ?? ''),
    pdfUrl: slip.url ?? null,
    brCode: inv.pix?.emv ?? null,
  };
};

/** Pix pela Cora: QR Code de cobrança (v2/invoices com payment_forms ["PIX"]). */
export function coraPixProvider(client: CoraClient = coraClient()): PixProvider {
  return {
    name: 'cora',
    txidLength: 25,
    async createCharge({ txid, amountCents, description, expiresIn, payer }) {
      if (amountCents < CORA_MIN_AMOUNT) throw new HttpError(400, 'Com a Cora o valor mínimo do Pix é R$ 5,00.');
      const doc = digits(payer?.taxId);
      if (!payer?.name || payer.name.trim().length < 3 || (doc.length !== 11 && doc.length !== 14)) {
        throw new HttpError(400, 'A Cora exige nome e CPF/CNPJ do pagador para gerar o Pix. Envie customer.name e customer.taxId.');
      }
      const name = (description || 'Pagamento').slice(0, 100);
      let inv: any;
      try {
        inv = await client.call('POST', '/v2/invoices', {
          code: txid,
          customer: customerOf(payer!),
          services: [{ name, description: name, amount: amountCents }],
          payment_terms: { due_date: dateInSP(expiresIn) },
          payment_forms: ['PIX'],
        }, { idempotencyKey: randomUUID() });
      } catch (e) { rethrow(e, 'o Pix'); }
      if (!inv.pix?.emv) throw new Error('Cora não devolveu o Pix copia e cola. Confira se a conta tem uma chave Pix cadastrada.');
      return { brCode: inv.pix.emv, txid: String(inv.id) };
    },
    async getStatus(invoiceId) {
      const inv = await client.call('GET', `/v2/invoices/${encodeURIComponent(invoiceId)}`);
      return { paid: isPaid(inv) };
    },
    async cancel(invoiceId) {
      await client.call('DELETE', `/v2/invoices/${encodeURIComponent(invoiceId)}`);
    },
    // A API da Cora não faz devolução nem transferência Pix; a devolução é feita no app (até 90 dias). Sem `refund` aqui.
    ...(client.env === 'stage' ? {
      async simulatePayment(invoiceId: string) {
        await client.call('POST', '/v2/invoices/pay', { id: invoiceId }, { idempotencyKey: randomUUID() });
      },
    } : {}),
  };
}

/** Boleto registrado pela Cora, sempre com o QR Code Pix junto (payment_forms ["BANK_SLIP", "PIX"]). */
export function coraBoletoProvider(client: CoraClient = coraClient()): BoletoProvider {
  async function issue(i: Pick<BoletoInput, 'customId' | 'amountCents' | 'dueDate' | 'description' | 'finePercent' | 'interestMonthly'> & { customer: BoletoCustomer }) {
    if (i.amountCents < BOLETO_MIN_CENTS) throw new HttpError(400, `${BOLETO_MIN_MESSAGE}.`); // Cora aceita R$ 5,00; a Dona Maria Pay pede R$ 10,00
    let inv: any;
    try {
      inv = await client.call('POST', '/v2/invoices', {
        code: i.customId,
        customer: customerOf(i.customer),
        services: [{ name: i.description.slice(0, 255), description: i.description.slice(0, 255), amount: i.amountCents }],
        payment_terms: {
          due_date: i.dueDate,
          ...(i.finePercent ? { fine: { rate: Math.round(i.finePercent * 100) / 100 } } : {}),
          ...(i.interestMonthly ? { interest: { rate: Math.round(i.interestMonthly * 100) / 100 } } : {}),
        },
        payment_forms: ['BANK_SLIP', 'PIX'],
      }, { idempotencyKey: randomUUID() });
    } catch (e) { rethrow(e, 'o boleto'); }
    return boletoResult(inv, i.amountCents, i.dueDate);
  }

  return {
    name: 'cora',
    createBoleto: i => issue(i),
    // carnê: uma fatura por parcela, vencimentos mês a mês
    async createCarnet(i) {
      const parts = splitInstallments(i.totalCents, i.installments);
      const parcels: BoletoResult[] = [];
      for (const [n, amount] of parts.entries()) {
        parcels.push(await issue({ ...i, customId: `${i.customId}-${n + 1}`, amountCents: amount, dueDate: addMonths(i.firstDueDate, n), description: `${i.description} (${n + 1}/${parts.length})` }));
      }
      return { carnetId: i.customId, pdfUrl: null, parcels };
    },
    async getStatus(invoiceId) {
      const inv = await client.call('GET', `/v2/invoices/${encodeURIComponent(invoiceId)}`);
      return { paid: isPaid(inv) };
    },
    async cancel(invoiceId) {
      await client.call('DELETE', `/v2/invoices/${encodeURIComponent(invoiceId)}`);
    },
    ...(client.env === 'stage' ? {
      async simulatePayment(invoiceId: string) {
        await client.call('POST', '/v2/invoices/pay', { id: invoiceId }, { idempotencyKey: randomUUID() });
      },
    } : {}),
  };
}

/** UUID estável a partir de um texto (mesma URL = mesmo Idempotency-Key, então rodar o script de novo não duplica). */
export function stableUuid(text: string) {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Cadastra na Cora o endpoint que recebe "fatura paga" (resource invoice, trigger paid). */
export async function registerCoraWebhook(url: string, client: CoraClient = coraClient()) {
  return client.call('POST', '/endpoints/', { url, resource: 'invoice', trigger: 'paid' }, { idempotencyKey: stableUuid(`${client.env}:${url}`) });
}

export async function listCoraWebhooks(client: CoraClient = coraClient()) {
  return client.call('GET', '/endpoints/');
}
