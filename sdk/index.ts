// SDK oficial SniperPay — zero dependências (Node 18+, Deno, Bun, Edge)
import { createHmac, timingSafeEqual } from 'node:crypto';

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

export interface BoletoCustomer { name: string; taxId: string; email?: string; cellphone?: string }

export interface CreateBoleto {
  /** centavos (mínimo R$ 5,00) */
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
    customer?: { name: string; taxId: string; email?: string; cellphone?: string };
    externalId?: string; interest?: Interest; fine?: Fine; coupon?: string; metadata?: Record<string, unknown>; utm?: Utm;
  };
}
export interface V2Transparent {
  id: string; externalId: string | null; amount: number; status: ChargeStatus; devMode: boolean; method: PayMethod;
  brCode: string | null; brCodeBase64: string | null; platformFee: number; url: string; customerId: string | null;
  barCode?: string; identificationNumber?: string; dueDate?: string; interest?: Interest | null; fine?: Fine | null;
  expiresAt: string; createdAt: string; updatedAt: string; paidAt: string | null; metadata: Record<string, unknown>;
}
export interface V2Refund { id: string; status: 'COMPLETE' | 'PROCESSING'; amount: number; reason: string | null; originalId: string; createdAt: string }

export class SniperPayError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export class SniperPay {
  private baseUrl: string;
  constructor(private apiKey: string, opts: { baseUrl?: string } = {}) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.sniperpay.com.br').replace(/\/$/, '');
  }

  private async raw<T>(method: string, path: string, body?: unknown) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as { data: T; error: string | null; pagination?: Pagination };
    if (json.error) throw new SniperPayError(json.error, res.status);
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
  balance = () => this.req<{ paidCount: number; gross: number; fees: number; net: number; pendingCount: number; pendingAmount: number }>('GET', '/v1/merchant/balance');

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
  };

  webhooks = {
    setUrl: (url: string | null) => this.req<{ url: string | null; secret: string }>('PUT', '/v1/merchant/webhook', { url }),
  };

  /** Valida a assinatura de um webhook recebido. Use o corpo CRU (string), não o JSON parseado. */
  static verifyWebhook(rawBody: string, headers: { timestamp: string; signature: string }, secret: string, toleranceSec = 300): boolean {
    if (Math.abs(Date.now() / 1000 - Number(headers.timestamp)) > toleranceSec) return false;
    const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(`${headers.timestamp}.${rawBody}`).digest('hex'));
    const got = Buffer.from(headers.signature);
    return expected.length === got.length && timingSafeEqual(expected, got);
  }
}

export default SniperPay;
