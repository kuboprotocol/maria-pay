import type { Mode } from '../ids.js';

/** Provedores que o roteador conhece. Os demais (static, efi, cora, inter, woovi da plataforma) seguem o caminho antigo. */
export type RouterProvider = 'infinitepay' | 'woovi';
export const ROUTER_PROVIDERS: RouterProvider[] = ['infinitepay', 'woovi'];

/**
 * O que quem pede a cobrança precisa. Sem nenhuma necessidade: Pix comum (vai para a InfinitePay, Pix R$ 0).
 * - inAppQr: o QR / copia e cola volta para dentro do nosso app, com a nossa marca (a InfinitePay só dá um link hospedado)
 * - split: dividir o valor (subconta, parceiro, transferência interna)
 * - pixAutomatico: recorrência Pix Automático
 */
export interface RouteNeeds { inAppQr?: boolean; split?: boolean; pixAutomatico?: boolean }

export type SplitType = 'SPLIT_SUB_ACCOUNT' | 'SPLIT_INTERNAL_TRANSFER' | 'SPLIT_PARTNER';
export interface SplitItem { pixKey: string; amountCents: number; type?: SplitType }

/** Credenciais por lojista, como ficam (cifradas) em sp_psp_accounts. */
export interface InfinitePayCredentials {
  /** InfiniteTag sem o $ */
  handle: string;
  /** API key do Checkout Integrado (inchk_...). Opcional, mas sem ela o link não expira nem fica de pagamento único. */
  apiKey?: string;
}
/**
 * Woovi de duas formas:
 * - appId: conta Woovi do próprio lojista (o dinheiro cai na conta dele). Preferida.
 * - subaccountPixKey: subconta virtual dentro da conta Woovi da plataforma (o dinheiro fica sob custódia da
 *   plataforma até o saque). Arriscada juridicamente; ver docs/PIX-ROUTER.md.
 */
export type WooviCredentials = { appId: string } | { subaccountPixKey: string; subaccountName?: string };
export type ProviderCredentials = InfinitePayCredentials | WooviCredentials;

export interface PspAccount {
  merchantId: string;
  mode: Mode;
  provider: RouterProvider;
  /** texto cifrado (crypto.seal) */
  credentials: string;
  /** dica não secreta para o painel, ex.: "$doc***" ou "conta própria" */
  label: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RouteAttempt { provider: RouterProvider; ok: boolean; ms: number; error?: string }

/** Uma cobrança criada pelo roteador: qual provedor, por quê, e o que o provedor devolveu. */
export interface PixRoute {
  chargeId: string;
  merchantId: string;
  kind: 'charge' | 'pix_automatico';
  provider: RouterProvider;
  /** order_nsu (InfinitePay) ou correlationID (Woovi) */
  providerRef: string;
  /** link hospedado (InfinitePay) ou paymentLinkUrl (Woovi) */
  paymentUrl: string | null;
  reason: string;
  attempts: RouteAttempt[];
  /** InfinitePay: invoice_slug, transaction_nsu, capture_method, paid_amount (chegam no webhook / retorno) */
  providerData: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface GatewayChargeInput {
  reference: string;
  amountCents: number;
  description?: string;
  expiresIn: number;
  payer?: { name?: string; taxId?: string; email?: string; cellphone?: string };
  split?: SplitItem[];
  /** para onde a InfinitePay manda o comprador depois de pagar (nunca usado para dar baixa sozinho) */
  returnUrl: string;
  webhookUrl: string;
  /** taxa da plataforma em centavos (só a subconta Woovi consegue reter na hora) */
  platformFeeCents: number;
}

export interface GatewayChargeResult {
  provider: RouterProvider;
  providerRef: string;
  brCode?: string;
  paymentUrl?: string;
  providerData?: Record<string, unknown>;
}

export interface GatewayStatus {
  paid: boolean;
  /** valor original da cobrança no provedor */
  amountCents?: number;
  /** valor efetivamente pago (InfinitePay: pode ser maior, com juros de parcelamento repassados) */
  paidAmountCents?: number;
  endToEndId?: string;
  captureMethod?: string;
  /** parcelas no cartão (InfinitePay) */
  installments?: number;
}

export interface PixAutomaticoInput {
  reference: string;
  amountCents: number;
  frequency: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUALLY' | 'ANNUALLY';
  /** texto do contrato (menos de 30 caracteres) */
  contract: string;
  dayDue: number;
  customer: {
    name: string; taxId: string; email?: string; cellphone?: string;
    address: { zipCode: string; street: string; number: string; neighborhood: string; city: string; state: string; complement?: string };
  };
}
export interface PixAutomaticoResult { provider: RouterProvider; providerRef: string; emv: string | null; paymentUrl: string | null; status: string; recurrencyId: string | null }

export interface PixGateway {
  provider: RouterProvider;
  capabilities: { inAppQr: boolean; split: boolean; pixAutomatico: boolean };
  createCharge(i: GatewayChargeInput): Promise<GatewayChargeResult>;
  /** null: ainda não dá para confirmar (InfinitePay sem transaction_nsu/slug) */
  checkStatus(route: PixRoute): Promise<GatewayStatus | null>;
  cancel?(route: PixRoute): Promise<void>;
  createPixAutomatico?(i: PixAutomaticoInput): Promise<PixAutomaticoResult>;
}

/** Erro do provedor. retryable: vale tentar o outro provedor (timeout, rede, 5xx, 429, credencial recusada). */
export class ProviderError extends Error {
  constructor(public provider: RouterProvider, message: string, public retryable: boolean, public status?: number) {
    super(message);
  }
}

/** Status HTTP que justificam tentar o outro provedor. 400/422 = dado ruim nosso: não adianta trocar. */
export const isRetryableStatus = (status?: number) => status === undefined || status >= 500 || status === 429 || status === 401 || status === 403 || status === 408;
