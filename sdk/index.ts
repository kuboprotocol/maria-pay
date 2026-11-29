// SDK oficial SniperPay — zero dependências (Node 18+, Deno, Bun, Edge)
import { createHmac, timingSafeEqual } from 'node:crypto';

export type ChargeStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED';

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

export class SniperPayError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export class SniperPay {
  private baseUrl: string;
  constructor(private apiKey: string, opts: { baseUrl?: string } = {}) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.sniperpay.com.br').replace(/\/$/, '');
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as { data: T; error: string | null };
    if (json.error) throw new SniperPayError(json.error, res.status);
    return json.data;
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

  fees = () => this.req<{ method: string; sniperpay: number; abacatepay: number; differencePercent: number }[]>('GET', '/v1/fees');
  balance = () => this.req<{ paidCount: number; gross: number; fees: number; net: number; pendingCount: number; pendingAmount: number }>('GET', '/v1/merchant/balance');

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
