import { readFileSync } from 'node:fs';
import { Agent, fetch as undiciFetch } from 'undici';
import { addMonths, barcodeToLine, BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE, isValidBarcode, minInstallment, splitInstallments } from '../boleto.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { decodePem } from './cora.js';
import type { BoletoCustomer, BoletoInput, BoletoProvider, BoletoResult, PixProvider } from './types.js';

/**
 * Banco Inter (Inter Empresas). OAuth2 client_credentials com client_id + client_secret e certificado mTLS (.crt + .key)
 * em todas as chamadas, inclusive na do token. Docs: https://developers.inter.co/references/token
 *
 * Pix: API Pix do Bacen em /pix/v2 (cob imediata, consulta, devolução, webhook por chave).
 * Boleto: API Cobrança v3 (boleto com Pix) em /cobranca/v3. A emissão é assíncrona: o POST devolve só o
 * codigoSolicitacao e a linha digitável aparece na consulta. O webhook do Inter não é assinado, então a Dona Maria Pay
 * usa um token secreto na URL e sempre consulta a cobrança de novo antes de dar baixa.
 */

export const INTER_BASE_URL = {
  sandbox: 'https://cdpj-sandbox.partners.uatinter.co',
  production: 'https://cdpj.partners.bancointer.com.br',
} as const;

/** Escopos pedidos no token. A integração no Internet Banking precisa ter essas permissões marcadas. */
export const INTER_SCOPES = 'cob.write cob.read pix.write pix.read webhook.write webhook.read boleto-cobranca.write boleto-cobranca.read';

/** Mínimo do boleto pelo Inter: o da Dona Maria Pay, R$ 10,00 (a API Cobrança do Inter aceita a partir de R$ 2,50). */
export const INTER_BOLETO_MIN = BOLETO_MIN_CENTS;

export type InterEnv = 'sandbox' | 'production';
export type InterFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export interface InterClient {
  env: InterEnv;
  call(method: string, path: string, body?: unknown): Promise<any>;
  /** esperas (ms) entre as consultas que buscam a linha digitável depois da emissão */
  pollDelays: number[];
}

function tlsMaterial() {
  const c = config.inter;
  const cert = c.certBase64 ? decodePem(c.certBase64) : c.certPath ? readFileSync(c.certPath, 'utf8') : '';
  const key = c.keyBase64 ? decodePem(c.keyBase64) : c.keyPath ? readFileSync(c.keyPath, 'utf8') : '';
  if (!c.clientId || !c.clientSecret || !cert || !key) throw new Error('Inter: defina INTER_CLIENT_ID, INTER_CLIENT_SECRET, INTER_CERT_BASE64 e INTER_KEY_BASE64');
  return { cert, key };
}

function mtlsFetch(): InterFetch {
  let agent: Agent | null = null;
  return async (url, init) => {
    agent ??= new Agent({ connect: tlsMaterial() });
    const res = await undiciFetch(url, { ...init, dispatcher: agent });
    return { status: res.status, text: () => res.text() };
  };
}

export function interClient(opts: { fetch?: InterFetch; env?: InterEnv; baseUrl?: string; pollDelays?: number[] } = {}): InterClient {
  const env = opts.env ?? config.inter.env;
  const base = (opts.baseUrl ?? INTER_BASE_URL[env]).replace(/\/$/, '');
  const doFetch = opts.fetch ?? mtlsFetch();
  let token: { value: string; exp: number } | null = null;
  let pending: Promise<string> | null = null;

  // token vale 60 min; renova um minuto antes e nunca pede dois ao mesmo tempo (limite: 5 tokens por minuto)
  async function auth(): Promise<string> {
    if (token && token.exp > Date.now() + 60_000) return token.value;
    pending ??= (async () => {
      const res = await doFetch(`${base}/oauth/v2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.inter.clientId, client_secret: config.inter.clientSecret, grant_type: 'client_credentials', scope: INTER_SCOPES,
        }).toString(),
      });
      const text = await res.text();
      if (res.status !== 200) throw new Error(`Inter auth falhou: ${res.status} ${text}`);
      const j = JSON.parse(text) as { access_token: string; expires_in?: number };
      token = { value: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
      return token.value;
    })().finally(() => { pending = null; });
    return pending;
  }

  async function call(method: string, path: string, body?: unknown, retried = false): Promise<any> {
    const headers: Record<string, string> = { Authorization: `Bearer ${await auth()}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (config.inter.account) headers['x-conta-corrente'] = config.inter.account;
    const res = await doFetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (res.status === 401 && !retried) { token = null; return call(method, path, body, true); }
    if (res.status >= 400) {
      let detail = text;
      try {
        const j = JSON.parse(text);
        const v = (j.violacoes ?? []).map((x: any) => [x.propriedade, x.razao].filter(Boolean).join(': '));
        detail = [j.detail ?? j.title ?? j.message, ...v].filter(Boolean).join('; ') || text;
      } catch { /* corpo vazio ou texto */ }
      const err = new Error(`Inter ${method} ${path}: ${res.status} ${detail}`) as Error & { status?: number; detail?: string };
      err.status = res.status; err.detail = detail;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  }

  return { env, call: (m, p, b) => call(m, p, b), pollDelays: opts.pollDelays ?? [0, 700, 1500, 3000] };
}

/** Erros de validação do Inter (400/422) voltam ao lojista como 400; o resto vira erro interno. */
function rethrow(e: unknown, what: string): never {
  const err = e as Error & { status?: number; detail?: string };
  if (err.status === 400 || err.status === 422) throw new HttpError(400, `O Inter recusou ${what}: ${err.detail || 'dados inválidos'}`);
  throw err;
}

const digits = (v?: string) => (v ?? '').replace(/\D/g, '');
const money = (cents: number) => (cents / 100).toFixed(2);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Pix pelo Inter: cobrança imediata (PUT /pix/v2/cob/:txid), padrão Bacen. */
export function interPixProvider(client: InterClient = interClient()): PixProvider {
  const cob = (txid: string) => `/pix/v2/cob/${encodeURIComponent(txid)}`;
  return {
    name: 'inter',
    txidLength: 32, // Inter: [a-zA-Z0-9]{26,35}
    async createCharge({ txid, amountCents, description, expiresIn, payer, pixKey }) {
      const chave = config.inter.pixKey || pixKey || config.pixKey;
      if (!chave) throw new Error('Inter: defina INTER_PIX_KEY com uma chave Pix da conta Inter');
      const body: any = { calendario: { expiracao: expiresIn }, valor: { original: money(amountCents) }, chave };
      if (description) body.solicitacaoPagador = description.slice(0, 140);
      const doc = digits(payer?.taxId);
      if (payer?.name && (doc.length === 11 || doc.length === 14)) body.devedor = { nome: payer.name.slice(0, 200), [doc.length === 14 ? 'cnpj' : 'cpf']: doc };
      let r: any;
      try { r = await client.call('PUT', cob(txid), body); } catch (e) { rethrow(e, 'o Pix'); }
      if (!r.pixCopiaECola) throw new Error('Inter não devolveu o Pix copia e cola. Confira se INTER_PIX_KEY é uma chave da conta.');
      return { brCode: r.pixCopiaECola };
    },
    async getStatus(txid) {
      const r = await client.call('GET', cob(txid));
      const pix = (r.pix ?? [])[0];
      return { paid: r.status === 'CONCLUIDA', endToEndId: pix?.endToEndId };
    },
    async cancel(txid) {
      await client.call('PATCH', cob(txid), { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' });
    },
    // Devolução Pix (padrão Bacen): PUT /pix/v2/pix/:e2eId/devolucao/:id — id com até 35 caracteres [a-zA-Z0-9], prazo de 90 dias
    async refund({ endToEndId, refundId, amountCents, reason }) {
      const id = refundId.replace(/[^A-Za-z0-9]/g, '').slice(0, 35);
      const r = await client.call('PUT', `/pix/v2/pix/${encodeURIComponent(endToEndId)}/devolucao/${id}`, {
        valor: money(amountCents),
        ...(reason ? { descricao: reason.slice(0, 140) } : {}),
      });
      if (r.status === 'NAO_REALIZADO') throw new Error(`Inter recusou a devolução: ${r.motivo ?? 'NAO_REALIZADO'}`);
      return { providerId: String(r.rtrId ?? r.id ?? id), status: r.status === 'DEVOLVIDO' ? 'COMPLETE' : 'PROCESSING' };
    },
    ...(client.env === 'sandbox' ? {
      // só no sandbox: paga a cob pelo valor original
      async simulatePayment(txid: string) {
        const c = await client.call('GET', cob(txid));
        await client.call('POST', `/pix/v2/cob/pagar/${encodeURIComponent(txid)}`, { valor: Number(c.valor?.original) });
      },
    } : {}),
  };
}

/** Pagador da API Cobrança: o Inter exige endereço completo (CEP, logradouro, cidade e UF). */
function pagadorOf(c: BoletoCustomer) {
  const doc = digits(c.taxId);
  const a = c.address;
  const cep = digits(a?.zipCode);
  if (!a || cep.length !== 8 || !a.street?.trim() || !a.city?.trim() || !/^[A-Za-z]{2}$/.test(a.state?.trim() ?? '')) {
    throw new HttpError(400, 'O Inter exige o endereço do pagador para emitir boleto. Envie customer.address com zipCode, street, number, neighborhood, city e state.');
  }
  const phone = digits(c.cellphone).replace(/^55(?=\d{10,11}$)/, '');
  return {
    cpfCnpj: doc,
    tipoPessoa: doc.length === 14 ? 'JURIDICA' : 'FISICA',
    nome: c.name.trim().slice(0, 100),
    endereco: a.street.trim().slice(0, 100),
    ...(a.number ? { numero: String(a.number).slice(0, 10) } : {}),
    ...(a.complement ? { complemento: a.complement.slice(0, 30) } : {}),
    ...(a.neighborhood ? { bairro: a.neighborhood.slice(0, 60) } : {}),
    cidade: a.city.trim().slice(0, 60),
    uf: a.state.trim().toUpperCase(),
    cep,
    ...(c.email ? { email: c.email.slice(0, 50) } : {}),
    ...(phone.length >= 10 ? { ddd: phone.slice(0, 2), telefone: phone.slice(2, 11) } : {}),
  };
}

const PAID = ['RECEBIDO', 'MARCADO_RECEBIDO'];

function boletoResult(r: any, amount: number, dueDate: string): BoletoResult {
  const barcode = digits(r.boleto?.codigoBarras);
  return {
    providerChargeId: String(r.cobranca?.codigoSolicitacao),
    amount: r.cobranca?.valorNominal ? Math.round(Number(r.cobranca.valorNominal) * 100) : amount,
    dueDate: r.cobranca?.dataVencimento ?? dueDate,
    barcode,
    digitableLine: isValidBarcode(barcode) ? barcodeToLine(barcode) : digits(r.boleto?.linhaDigitavel),
    pdfUrl: null, // o PDF sai pela API (GET /cobrancas/:id/pdf); a Dona Maria Pay serve em /pay/:id/boleto.pdf
    brCode: r.pix?.pixCopiaECola ?? null,
  };
}

/** Boleto com Pix pela API Cobrança v3 do Inter. */
export function interBoletoProvider(client: InterClient = interClient()): BoletoProvider {
  const path = (id: string) => `/cobranca/v3/cobrancas/${encodeURIComponent(id)}`;

  async function issue(i: Pick<BoletoInput, 'customId' | 'amountCents' | 'dueDate' | 'description' | 'finePercent' | 'interestMonthly'> & { customer: BoletoCustomer }) {
    if (i.amountCents < INTER_BOLETO_MIN) throw new HttpError(400, `${BOLETO_MIN_MESSAGE}.`);
    const pagador = pagadorOf(i.customer);
    let created: any;
    try {
      created = await client.call('POST', '/cobranca/v3/cobrancas', {
        seuNumero: i.customId.replace(/[^A-Za-z0-9]/g, '').slice(-15),
        valorNominal: Number(money(i.amountCents)),
        dataVencimento: i.dueDate,
        numDiasAgenda: Math.max(0, Math.min(60, config.boletoGraceDays)),
        pagador,
        ...(i.finePercent ? { multa: { codigo: 'PERCENTUAL', taxa: Math.round(i.finePercent * 100) / 100 } } : {}),
        ...(i.interestMonthly ? { mora: { codigo: 'TAXAMENSAL', taxa: Math.round(i.interestMonthly * 100) / 100 } } : {}),
        mensagem: { linha1: i.description.slice(0, 78) },
        formasRecebimento: ['BOLETO', 'PIX'],
      });
    } catch (e) { rethrow(e, 'o boleto'); }
    const id = String(created.codigoSolicitacao);
    // emissão assíncrona: consulta até a linha digitável aparecer
    let r: any = { cobranca: { codigoSolicitacao: id } };
    for (const wait of client.pollDelays) {
      if (wait) await sleep(wait);
      r = await client.call('GET', path(id)).catch(() => r);
      if (r.cobranca?.situacao === 'FALHA_EMISSAO') throw new HttpError(400, 'O Inter não conseguiu emitir o boleto (FALHA_EMISSAO). Confira os dados do pagador.');
      if (r.boleto?.codigoBarras) break;
    }
    if (!r.boleto?.codigoBarras) console.warn(`[inter] boleto ${id} ainda em processamento; a linha digitável entra na próxima consulta`);
    return boletoResult(r, i.amountCents, i.dueDate);
  }

  return {
    name: 'inter',
    createBoleto: i => issue(i),
    // carnê: uma cobrança por parcela, vencimentos mês a mês
    async createCarnet(i) {
      if (minInstallment(i.totalCents, i.installments) < INTER_BOLETO_MIN) throw new HttpError(400, `${BOLETO_MIN_MESSAGE}: cada parcela do carnê precisa ser de no mínimo R$ 10,00.`);
      const parts = splitInstallments(i.totalCents, i.installments);
      const parcels: BoletoResult[] = [];
      for (const [n, amount] of parts.entries()) {
        parcels.push(await issue({ ...i, customId: `${i.customId.slice(-12)}p${n + 1}`, amountCents: amount, dueDate: addMonths(i.firstDueDate, n), description: `${i.description} (${n + 1}/${parts.length})` }));
      }
      return { carnetId: i.customId, pdfUrl: null, parcels };
    },
    async getStatus(id) {
      const r = await client.call('GET', path(id));
      return { paid: PAID.includes(r.cobranca?.situacao) };
    },
    async getBoleto(id) {
      const r = await client.call('GET', path(id));
      return r.boleto?.codigoBarras ? boletoResult(r, 0, '') : null;
    },
    async getPdf(id) {
      const r = await client.call('GET', `${path(id)}/pdf`);
      return Buffer.from(String(r.pdf ?? ''), 'base64');
    },
    async cancel(id) {
      await client.call('POST', `${path(id)}/cancelar`, { motivoCancelamento: 'Cancelado pelo vendedor' });
    },
    ...(client.env === 'sandbox' ? {
      async simulatePayment(id: string) {
        await client.call('POST', `${path(id)}/pagar`, { pagarCom: 'BOLETO' });
      },
    } : {}),
  };
}

/**
 * Cadastra os dois webhooks do Inter: Pix (por chave, PUT /pix/v2/webhook/:chave) e Cobrança (PUT /cobranca/v3/cobrancas/webhook).
 * PUT substitui o que houver, então rodar de novo não duplica.
 */
export async function registerInterWebhooks(urls: { pix: string; cobranca: string }, client: InterClient = interClient(), pixKey = config.inter.pixKey || config.pixKey) {
  if (!pixKey) throw new Error('Defina INTER_PIX_KEY');
  await client.call('PUT', `/pix/v2/webhook/${encodeURIComponent(pixKey)}`, { webhookUrl: urls.pix });
  await client.call('PUT', '/cobranca/v3/cobrancas/webhook', { webhookUrl: urls.cobranca });
  const [pix, cobranca] = await Promise.all([
    client.call('GET', `/pix/v2/webhook/${encodeURIComponent(pixKey)}`).catch((e: Error) => ({ erro: e.message })),
    client.call('GET', '/cobranca/v3/cobrancas/webhook').catch((e: Error) => ({ erro: e.message })),
  ]);
  return { pix, cobranca };
}
