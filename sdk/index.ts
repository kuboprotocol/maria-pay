// SDK oficial Dona Maria Pay — zero dependências (Node 18+, Deno, Bun, Edge)
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Chave pública de assinatura dos webhooks da Dona Maria Pay. Igual para todas as contas:
 * X-Webhook-Signature = base64(HMAC-SHA256(corpo cru, esta chave)).
 */
export const MARIAPAY_WEBHOOK_PUBLIC_KEY =
  '5I3sRLuE2aSbSx3PtKzAiWgfK39zN2hp8B7Jhi2xn3QUmpT14ZIaWGNXsm6upvRFoiszscwi9CntL1k3reX0DM6PPam89xz0may1j6cccdmAsd59lsec334CMusPBNcQMGajPLSnMbJO8vm7ERYauGYRB1aJjZkQLwUsYoXl72uRhApzI1l10lYR2QbH33ldJEJfCZfBsYa9KacCigrqIKMh1pUk5oU7362svTjneZskovToAXpx4RuShiBlrEfn';

export type ChargeStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED' | 'REFUNDED';

export interface BoletoInfo {
  providerChargeId: string; barcode: string; digitableLine: string; dueDate: string;
  pdfUrl: string | null; installment: number | null; installments: number | null; carnetId: string | null;
}

export interface PixCharge {
  id: string;
  kind: 'pix' | 'boleto';
  amount: number;
  fee: number;
  netAmount: number;
  boleto: BoletoInfo | null;
  paymentUrl: string;
  status: ChargeStatus;
  devMode: boolean;
  description: string | null;
  brCode: string | null;
  brCodeBase64: string | null;
  customer: Record<string, string> | null;
  metadata: Record<string, unknown> | null;
  endToEndId: string | null;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
}

export interface CreatePixCharge {
  /** valor em centavos (R$ 10,00 = 1000) */
  amount: number;
  /** segundos até expirar (padrão 3600) */
  expiresIn?: number;
  description?: string;
  customer?: { name?: string; email?: string; taxId?: string; cellphone?: string };
  metadata?: Record<string, unknown>;
}

export type Charge = PixCharge;

/** address: obrigatório para boleto quando o provedor é o Inter */
export interface BoletoCustomer { name: string; taxId: string; email?: string; cellphone?: string; address?: Partial<Address> & Pick<Address, 'zipCode' | 'street' | 'city' | 'state'> }

export interface CreateBoleto {
  /** centavos (mínimo R$ 10,00) */
  amount: number;
  /** YYYY-MM-DD */
  dueDate: string;
  description: string;
  customer: BoletoCustomer;
  /** multa após vencimento, % (máx. 2) */
  finePercent?: number;
  /** juros ao mês, % */
  interestMonthly?: number;
  metadata?: Record<string, unknown>;
}

export interface CreateCarne extends Omit<CreateBoleto, 'amount' | 'dueDate'> {
  /** valor total em centavos, dividido nas parcelas */
  totalAmount: number;
  /** 2 a 24 */
  installments: number;
  /** vencimento da 1ª parcela; as demais vencem mês a mês */
  firstDueDate: string;
}

export interface Carne { carnetId: string; totalAmount: number; installments: number; pdfUrl?: string | null; paidInstallments?: number; parcels: Charge[] }

// ---------- API v2 ----------
export interface ListParams { limit?: number; after?: string; before?: string; startDate?: string; endDate?: string; [filter: string]: string | number | undefined }
export interface Pagination { hasMore: boolean; next: string | null; before: string | null }
export interface Page<T> { data: T[]; pagination: Pagination }

export type ProductCycle = 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUALLY' | 'ANNUALLY';
export interface V2Product {
  id: string; externalId: string; name: string; description: string; imageUrl: string | null; price: number; currency: 'BRL';
  cycle: ProductCycle | null; trialDays: number | null; hasFile: boolean; status: 'ACTIVE' | 'ARCHIVED'; devMode: boolean; createdAt: string; updatedAt: string;
}
export interface CreateProduct {
  externalId: string; name: string; price: number; currency?: 'BRL'; description?: string; imageUrl?: string | null;
  fileUrl?: string; cycle?: ProductCycle | null; trialDays?: number;
}

export interface Address { zipCode: string; street: string; number: string; neighborhood: string; city: string; state: string; complement?: string }
export interface V2Customer {
  id: string; devMode: boolean; name: string | null; email: string | null; taxId: string | null; cellphone: string | null;
  country: 'BR'; zipCode: string | null; address: Address | null; metadata: Record<string, string>; createdAt: string; updatedAt: string;
}
export interface CreateCustomer { email: string; name?: string; taxId?: string; cellphone?: string; zipCode?: string; address?: Address; metadata?: Record<string, string> }

export interface V2Coupon {
  id: string; notes: string | null; maxRedeems: number; redeemsCount: number; discountKind: 'PERCENTAGE' | 'FIXED'; discount: number;
  devMode: boolean; status: 'ACTIVE' | 'DISABLED' | 'EXPIRED'; startsAt: string | null; expiresAt: string | null; createdAt: string; updatedAt: string;
}
export interface CreateCoupon {
  code: string; discountKind: 'PERCENTAGE' | 'FIXED';
  /** PERCENTAGE: centésimos de % (1000 = 10%). FIXED: centavos */
  discount: number;
  /** -1 = ilimitado */
  maxRedeems: number; notes?: string; startsAt?: string; expiresAt?: string;
}

export type PayMethod = 'PIX' | 'BOLETO';
export interface Interest { value: number }
export interface Fine { value: number; type: 'PERCENTAGE' | 'FIXED' }
export interface CreateCheckout {
  items: { id: string; quantity?: number }[]; methods?: PayMethod[]; returnUrl?: string; completionUrl?: string; customerId?: string;
  coupons?: string[]; externalId?: string; dueDate?: string; interest?: Interest; fine?: Fine; metadata?: Record<string, unknown>;
}
export interface V2Checkout {
  id: string; externalId: string | null; url: string; amount: number; paidAmount: number | null; items: { id: string; quantity: number }[];
  status: 'PENDING' | 'PAID' | 'REFUNDED' | 'REDEEMED' | 'ACTIVE' | 'CANCELLED'; methods: PayMethod[]; frequency: 'ONE_TIME' | 'MULTIPLE_PAYMENTS';
  coupons: string[]; devMode: boolean; customerId: string | null; returnUrl: string | null; completionUrl: string | null; dueDate: string | null;
  interest: Interest | null; fine: Fine | null; metadata: Record<string, unknown>; createdAt: string; updatedAt: string;
}
export interface Utm { source?: string; medium?: string; campaign?: string; term?: string; content?: string; src?: string; sck?: string }
export interface CreateTransparent {
  method: PayMethod;
  data: {
    amount: number; expiresIn?: number; dueDate?: string; description?: string;
    customer?: { name: string; taxId: string; email?: string; cellphone?: string; address?: Address };
    externalId?: string; interest?: Interest; fine?: Fine; coupon?: string; metadata?: Record<string, unknown>; utm?: Utm;
  };
}
export interface V2Transparent {
  id: string; externalId: string | null; amount: number; status: ChargeStatus; devMode: boolean; method: PayMethod;
  brCode: string | null; brCodeBase64: string | null; platformFee: number; url: string; customerId: string | null;
  barCode?: string; identificationNumber?: string; dueDate?: string; interest?: Interest | null; fine?: Fine | null;
  expiresAt: string; createdAt: string; updatedAt: string; paidAt: string | null; metadata: Record<string, unknown>;
}
export type WebhookEvent =
  | 'checkout.completed' | 'checkout.refunded' | 'checkout.disputed' | 'checkout.lost'
  | 'transparent.completed' | 'transparent.refunded' | 'transparent.disputed' | 'transparent.lost'
  | 'subscription.completed' | 'subscription.trial_started' | 'subscription.cancelled' | 'subscription.renewed'
  | 'payout.completed' | 'payout.failed' | 'transfer.completed' | 'transfer.failed' | 'pix_key.received' | 'pix_key.refunded';
export interface CreateWebhook {
  name: string;
  /** URL HTTPS pública */
  endpoint: string;
  /** 32+ caracteres; sem ele, a Dona Maria Pay gera um e devolve em `secret` só nesta resposta */
  secret?: string;
  events: WebhookEvent[];
}
export interface V2Webhook { id: string; name: string; endpoint: string; events: WebhookEvent[]; devMode: boolean; v2: true; createdAt: string; updatedAt: string; secret?: string }
export interface V2Refund { id: string; status: 'COMPLETE' | 'PROCESSING'; amount: number; reason: string | null; originalId: string; createdAt: string }

export class MariaPayError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export class MariaPay {
  private baseUrl: string;
  constructor(private apiKey: string, opts: { baseUrl?: string } = {}) {
    this.baseUrl = (opts.baseUrl ?? 'https://sniperpay-api-production.up.railway.app').replace(/\/$/, '');
  }

  private async raw<T>(method: string, path: string, body?: unknown) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as { data: T; error: string | null; pagination?: Pagination };
    if (json.error) throw new MariaPayError(json.error, res.status);
    return json;
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.raw<T>(method, path, body)).data;
  }
  private qs(p: Record<string, string | number | undefined> = {}) {
    const e = Object.entries(p).filter(([, v]) => v !== undefined && v !== '');
    return e.length ? '?' + new URLSearchParams(e.map(([k, v]) => [k, String(v)])).toString() : '';
  }
  private async page<T>(path: string, p?: ListParams): Promise<Page<T>> {
    const r = await this.raw<T[]>('GET', path + this.qs(p));
    return { data: r.data, pagination: r.pagination ?? { hasMore: false, next: null, before: null } };
  }

  pix = {
    keys: {
      /** sem argumento: gera chave aleatória; com key: cadastra uma chave existente */
      create: (key?: string) => this.req<{ id: string; key: string; type: string }>('POST', '/v1/pix/keys', key ? { key } : {}),
      list: () => this.req<{ id: string; key: string; type: string; default: boolean }[]>('GET', '/v1/pix/keys'),
    },
    /** QR Pix com valor fixo (estático, reutilizável, sem confirmação) */
    staticQr: (input: { amount?: number; description?: string } = {}) =>
      this.req<{ brCode: string; brCodeBase64: string; pixKey: string; amount: number | null }>('POST', '/v1/pix/static', input),
    create: (input: CreatePixCharge) => this.req<PixCharge>('POST', '/v1/pix/charges', input),
    get: (id: string) => this.req<PixCharge>('GET', `/v1/pix/charges/${id}`),
    list: (limit = 20) => this.req<PixCharge[]>('GET', `/v1/pix/charges?limit=${limit}`),
    cancel: (id: string) => this.req<PixCharge>('POST', `/v1/pix/charges/${id}/cancel`),
    /** só com chave sp_test_ */
    simulatePayment: (id: string) => this.req<PixCharge>('POST', `/v1/pix/charges/${id}/simulate-payment`),
  };

  boletos = {
    create: (input: CreateBoleto) => this.req<Charge>('POST', '/v1/boletos', input),
    /** boleto parcelado (carnê) */
    createCarne: (input: CreateCarne) => this.req<Carne>('POST', '/v1/boletos/carne', input),
    getCarne: (carnetId: string) => this.req<Carne>('GET', `/v1/boletos/carne/${carnetId}`),
    get: (id: string) => this.req<Charge>('GET', `/v1/boletos/${id}`),
    list: (limit = 20) => this.req<Charge[]>('GET', `/v1/boletos?limit=${limit}`),
    cancel: (id: string) => this.req<Charge>('POST', `/v1/boletos/${id}/cancel`),
    simulatePayment: (id: string) => this.req<Charge>('POST', `/v1/boletos/${id}/simulate-payment`),
  };

  fees = () => this.req<{ method: string; fee: number; feeFormatted: string; chargedWhen: string }[]>('GET', '/v1/fees');
  /** saldo: net = gross - fees - refunded (a taxa da venda reembolsada não volta) */
  balance = () => this.req<{ paidCount: number; gross: number; fees: number; refundedCount: number; refunded: number; net: number; pendingCount: number; pendingAmount: number }>('GET', '/v1/merchant/balance');

  /** API v2: produtos, clientes, cupons, checkout, links de pagamento e checkout transparente */
  v2 = {
    products: {
      create: (input: CreateProduct) => this.req<V2Product>('POST', '/v2/products/create', input),
      list: (p?: ListParams) => this.page<V2Product>('/v2/products/list', p),
      get: (by: { id?: string; externalId?: string; name?: string }) => this.req<V2Product>('GET', '/v2/products/get' + this.qs(by)),
      /** arquiva o produto */
      delete: (id: string) => this.req<V2Product>('POST', '/v2/products/delete' + this.qs({ id })),
    },
    customers: {
      /** cria ou atualiza (procura por CPF/CNPJ, depois e-mail, depois celular) */
      create: (input: CreateCustomer) => this.req<V2Customer>('POST', '/v2/customers/create', input),
      list: (p?: ListParams) => this.page<V2Customer>('/v2/customers/list', p),
      get: (by: { id?: string; email?: string; taxId?: string }) => this.req<V2Customer>('GET', '/v2/customers/get' + this.qs(by)),
      delete: (id: string) => this.req<V2Customer>('POST', '/v2/customers/delete' + this.qs({ id })),
    },
    coupons: {
      /** mesmo código: devolve o cupom existente */
      create: (input: CreateCoupon) => this.req<V2Coupon>('POST', '/v2/coupons/create', input),
      list: (p?: ListParams) => this.page<V2Coupon>('/v2/coupons/list', p),
      get: (code: string) => this.req<V2Coupon>('GET', '/v2/coupons/get' + this.qs({ id: code })),
      delete: (code: string) => this.req<V2Coupon>('POST', '/v2/coupons/delete' + this.qs({ id: code })),
      toggle: (code: string) => this.req<V2Coupon>('POST', '/v2/coupons/toggle', { id: code }),
    },
    checkouts: {
      create: (input: CreateCheckout) => this.req<V2Checkout>('POST', '/v2/checkouts/create', input),
      list: (p?: ListParams) => this.page<V2Checkout>('/v2/checkouts/list', p),
      get: (by: { id?: string; externalId?: string; customerId?: string }) => this.req<V2Checkout>('GET', '/v2/checkouts/get' + this.qs(by)),
      refund: (id: string, reason?: string) => this.req<V2Refund>('POST', '/v2/checkouts/refund', { id, reason }),
    },
    paymentLinks: {
      create: (input: Omit<CreateCheckout, 'customerId'>) => this.req<V2Checkout>('POST', '/v2/payment-links/create', input),
      list: (p?: ListParams) => this.page<V2Checkout>('/v2/payment-links/list', p),
      get: (by: { id?: string; externalId?: string }) => this.req<V2Checkout>('GET', '/v2/payment-links/get' + this.qs(by)),
      /** id do pagamento (pix_char_...), não do link */
      refund: (id: string, reason?: string) => this.req<V2Refund>('POST', '/v2/payment-links/refund', { id, reason }),
    },
    transparents: {
      create: (input: CreateTransparent) => this.req<V2Transparent>('POST', '/v2/transparents/create', input),
      list: (p?: ListParams) => this.page<V2Transparent>('/v2/transparents/list', p),
      get: (id: string) => this.req<V2Transparent>('GET', '/v2/transparents/get' + this.qs({ id })),
      check: (id: string) => this.req<{ id: string; status: ChargeStatus; expiresAt: string }>('GET', '/v2/transparents/check' + this.qs({ id })),
      /** só com chave sp_test_ */
      simulatePayment: (id: string) => this.req<V2Transparent>('POST', '/v2/transparents/simulate-payment' + this.qs({ id })),
      refund: (id: string, reason?: string) => this.req<V2Refund>('POST', '/v2/transparents/refund', { id, reason }),
    },
    webhooks: {
      create: (input: CreateWebhook) => this.req<V2Webhook>('POST', '/v2/webhooks/create', input),
      list: (p?: ListParams & { search?: string }) => this.page<V2Webhook>('/v2/webhooks/list', p),
      get: (id: string) => this.req<V2Webhook>('GET', '/v2/webhooks/get' + this.qs({ id })),
      delete: async (id: string) => { await this.raw<undefined>('POST', '/v2/webhooks/delete' + this.qs({ id })); },
    },
  };

  webhooks = {
    setUrl: (url: string | null) => this.req<{ url: string | null; secret: string }>('PUT', '/v1/merchant/webhook', { url }),
  };

  /**
   * Confere um webhook recebido: o secret (header X-Webhook-Secret ou ?webhookSecret=) em tempo constante
   * e a assinatura X-Webhook-Signature sobre o corpo CRU (antes do JSON.parse).
   *
   *   MariaPay.verifyWebhook(rawBody, {
   *     secret: req.get('X-Webhook-Secret') ?? req.query.webhookSecret,
   *     signature: req.get('X-Webhook-Signature'),
   *   }, process.env.MARIAPAY_WEBHOOK_SECRET!)
   *
   * Compatível com o formato antigo da v1: passe { timestamp, signature } com X-MariaPay-Timestamp/Signature (ou os nomes antigos X-SniperPay-*, com os mesmos valores).
   */
  static verifyWebhook(
    rawBody: string | Uint8Array,
    received: { secret?: string | null; signature?: string | null } | { timestamp: string; signature: string },
    expectedSecret: string,
    opts: { publicKey?: string; toleranceSec?: number } = {},
  ): boolean {
    if ('timestamp' in received) {
      const tol = opts.toleranceSec ?? 300;
      if (Math.abs(Date.now() / 1000 - Number(received.timestamp)) > tol) return false;
      const body = typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8');
      return safeEqual('sha256=' + createHmac('sha256', expectedSecret).update(`${received.timestamp}.${body}`).digest('hex'), received.signature);
    }
    if (!received.secret || !received.signature || !expectedSecret) return false;
    return safeEqual(received.secret, expectedSecret) && MariaPay.verifyWebhookSignature(rawBody, received.signature, opts.publicKey);
  }

  /** Só a assinatura: base64(HMAC-SHA256(corpo cru, chave pública da Dona Maria Pay)) === X-Webhook-Signature */
  static verifyWebhookSignature(rawBody: string | Uint8Array, signature: string, publicKey = MARIAPAY_WEBHOOK_PUBLIC_KEY): boolean {
    const expected = createHmac('sha256', publicKey).update(rawBody).digest('base64');
    return safeEqual(expected, signature ?? '');
  }
}

function safeEqual(a: string, b: string) {
  const A = Buffer.from(a, 'utf8'), B = Buffer.from(b, 'utf8');
  return A.length === B.length && timingSafeEqual(A, B);
}

/** Nomes antigos (antes da troca de marca), mantidos por compatibilidade. */
export { MariaPay as SniperPay, MariaPayError as SniperPayError };
export const SNIPERPAY_WEBHOOK_PUBLIC_KEY = MARIAPAY_WEBHOOK_PUBLIC_KEY;

export default MariaPay;
