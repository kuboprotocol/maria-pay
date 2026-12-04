import { ProviderError, isRetryableStatus, type GatewayChargeInput, type GatewayStatus, type InfinitePayCredentials, type PixGateway, type PixRoute } from './types.js';

/**
 * InfinitePay — Checkout Integrado. Pix com taxa R$ 0 (vale para MEI, CPF e CNPJ).
 * Docs: https://www.infinitepay.io/checkout-documentacao
 *
 * - POST /links cria um link hospedado (a API NÃO devolve QR nem copia e cola; não há checkout transparente).
 * - O comprador paga na página da InfinitePay (marca deles). O cartão fica sempre ligado no link; só o Pix liga/desliga.
 * - Webhook (por link, sem cadastro) NÃO é assinado: a baixa só acontece depois de POST /payment_check.
 * - payment_check exige handle + order_nsu + transaction_nsu + slug; transaction_nsu e slug chegam no webhook
 *   (invoice_slug) ou na redirect_url. Sem eles não dá para confirmar.
 * - amount (valor original) e paid_amount (pago) podem ser diferentes (parcelamento com juros repassados).
 * - Não existe sandbox: qualquer teste real cria link real (mínimo R$ 1,00). Os testes daqui usam fetch falso.
 * - Não existe cancelamento de link nem estorno pela API (só pelo app). Sem API key o link nunca expira.
 */

export const INFINITEPAY_BASE_URL = 'https://api.checkout.infinitepay.io';

export type IpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const defaultFetch: IpFetch = async (url, init) => {
  const res = await fetch(url, init);
  return { status: res.status, text: () => res.text() };
};

export const normalizeHandle = (h: string) => h.trim().replace(/^\$/, '');
export const isValidHandle = (h: string) => /^[A-Za-z0-9_.-]{2,64}$/.test(normalizeHandle(h));

/** valid_until em horário de Brasília (a InfinitePay aceita ISO 8601 com fuso), até 1 ano à frente */
function validUntil(expiresIn: number, now = Date.now()) {
  const secs = Math.min(Math.max(expiresIn, 300), 365 * 24 * 3600 - 3600);
  const d = new Date(now + secs * 1000 - 3 * 3600 * 1000);
  return `${d.toISOString().slice(0, 19)}-03:00`;
}

function phone(v?: string) {
  const d = (v ?? '').replace(/\D/g, '');
  if (d.length < 10) return undefined;
  return `+${d.length <= 11 ? `55${d}` : d}`;
}

export function infinitePayGateway(creds: InfinitePayCredentials, opts: { fetch?: IpFetch; baseUrl?: string } = {}): PixGateway {
  const base = (opts.baseUrl ?? INFINITEPAY_BASE_URL).replace(/\/$/, '');
  const doFetch = opts.fetch ?? defaultFetch;
  const handle = normalizeHandle(creds.handle);

  async function call(path: string, body: unknown): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (creds.apiKey) headers['X-Api-Key'] = creds.apiKey; // só no servidor, nunca no front
    let res: { status: number; text(): Promise<string> };
    try {
      res = await doFetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new ProviderError('infinitepay', `InfinitePay ${path}: falha de rede (${(e as Error).message})`, true);
    }
    const text = await res.text();
    if (res.status >= 400) {
      let detail = text;
      try { const j = JSON.parse(text); detail = j.message ?? j.error ?? j.code ?? text; } catch { /* corpo não-JSON */ }
      throw new ProviderError('infinitepay', `InfinitePay ${path}: ${res.status} ${String(detail).slice(0, 300)}`, isRetryableStatus(res.status), res.status);
    }
    try { return text ? JSON.parse(text) : {}; } catch { throw new ProviderError('infinitepay', `InfinitePay ${path}: resposta inesperada`, true, res.status); }
  }

  return {
    provider: 'infinitepay',
    capabilities: { inAppQr: false, split: false, pixAutomatico: false },

    async createCharge(i: GatewayChargeInput) {
      if (i.split?.length) throw new ProviderError('infinitepay', 'A InfinitePay não faz split', false);
      const body: Record<string, unknown> = {
        handle,
        items: [{ quantity: 1, price: i.amountCents, description: (i.description || 'Pedido').slice(0, 140) }],
        order_nsu: i.reference,
        redirect_url: i.returnUrl,
        webhook: { url: i.webhookUrl, events: ['paid', 'canceled', 'refunded'] },
      };
      const customer: Record<string, string> = {};
      if (i.payer?.name) customer.name = i.payer.name.slice(0, 200);
      if (i.payer?.email) customer.email = i.payer.email;
      const ph = phone(i.payer?.cellphone);
      if (ph) customer.phone_number = ph;
      if (Object.keys(customer).length) body.customer = customer;
      // options exige API key. O cartão continua sempre ligado (regra da InfinitePay); aqui só garantimos o Pix.
      if (creds.apiKey) body.options = { payment_methods_enabled: ['credit_card', 'pix'], single_payment: true, valid_until: validUntil(i.expiresIn) };
      const r = await call('/links', body);
      // A doc só diz "a URL do link que vem na resposta"; aceita os nomes prováveis.
      const url = r.url ?? r.link ?? r.payment_url ?? r.checkout_url ?? r.data?.url ?? r.data?.link;
      if (!url || typeof url !== 'string') throw new ProviderError('infinitepay', 'InfinitePay não devolveu a URL do link', true);
      const slug = r.slug ?? r.invoice_slug ?? r.data?.slug;
      return { provider: 'infinitepay', providerRef: i.reference, paymentUrl: url, providerData: slug ? { invoice_slug: String(slug) } : undefined };
    },

    async checkStatus(route: PixRoute): Promise<GatewayStatus | null> {
      const d = route.providerData ?? {};
      const transaction_nsu = d.transaction_nsu as string | undefined;
      const slug = (d.invoice_slug ?? d.slug) as string | undefined;
      if (!transaction_nsu || !slug) return null; // ainda não veio webhook nem retorno
      const r = await call('/payment_check', { handle, order_nsu: route.providerRef, transaction_nsu, slug });
      const paid = r.success === true && r.paid === true;
      return {
        paid,
        amountCents: r.amount != null ? Number(r.amount) : undefined,
        paidAmountCents: r.paid_amount != null ? Number(r.paid_amount) : undefined,
        captureMethod: r.capture_method ?? undefined,
        installments: r.installments != null ? Number(r.installments) : undefined,
      };
    },
    // Sem cancel: a InfinitePay não cancela link pela API. Com API key o link expira em valid_until.
  };
}
