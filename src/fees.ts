// Taxas Dona Maria Pay — Pix e boleto: fixas por transação paga, em centavos.
// Cartão (link/Checkout InfinitePay): a taxa da InfinitePay + 40% em cima dela (margem Vertal).
//
// Duas faixas (fee_tier do lojista, sp_merchants.fee_tier):
//  - 'platform'  = lojas da própria plataforma (Donas / Dona Maria Pix, Splittpeças, apps da Vertal): taxa cheia.
//  - 'developer' = desenvolvedores externos com a própria API key (cadastro pelo app): 50% de desconto na parte Vertal.
//    Pix R$ 0,49 → R$ 0,25 (metade arredondada para cima no meio centavo: 24,5 → 25).
//    Cartão: margem 40% → 20% (4,20% à vista → 5,04%). A taxa da InfinitePay não tem desconto.
//    Boleto: valor próprio da faixa, R$ 5,25 → R$ 3,15 (FEE_BOLETO_DEVELOPER_CENTS). Custo Woovi: R$ 2,99 por boleto pago.
const envInt = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);
const envNum = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);

//  - 'owner'     = loja do próprio dono da Vertal (decisão do Laércio, 03/12/2026 20:57): Pix sem taxa (R$ 0,00);
//    boleto e cartão iguais à faixa 'platform'. Só o admin liga (PATCH /admin/merchants/:id { "feeTier": "owner" }).
export type FeeTier = 'platform' | 'developer' | 'owner';
export const FEE_TIERS: FeeTier[] = ['platform', 'developer', 'owner'];
export const isFeeTier = (v: unknown): v is FeeTier => v === 'platform' || v === 'developer' || v === 'owner';
/** Lojista sem faixa gravada (registro antigo, memória) paga a taxa cheia. */
export const tierOrDefault = (t?: string | null): FeeTier => (t === 'developer' || t === 'owner' ? t : 'platform');
/** Pix da faixa 'owner': R$ 0,00. */
export const PIX_OWNER_CENTS = 0;

/** Desconto da faixa 'developer' sobre a parte Vertal: 0,5 = 50%. */
export const DEVELOPER_DISCOUNT = 0.5;

export const FEES = {
  pix: envInt('FEE_PIX_CENTS') ?? 49,        // R$ 0,49 por Pix pago (provedor InfinitePay, custo Pix R$ 0 lá)
  boleto: envInt('FEE_BOLETO_CENTS') ?? 525, // R$ 5,25 por boleto pago / parcela do carnê (provedor Woovi)
};

/** Provedor de cada meio, para a tabela pública. */
export const PROVIDERS = { pix: 'InfinitePay', boleto: 'Woovi', credit_card: 'InfinitePay' } as const;

export type ChargeKind = keyof typeof FEES;

/** Metade arredondada para cima no meio centavo (49 → 25). */
const halfUp = (cents: number) => Math.floor(cents * (1 - DEVELOPER_DISCOUNT) + 0.5);

/** Boleto da faixa 'developer': valor fixo próprio (FEE_BOLETO_DEVELOPER_CENTS), padrão R$ 3,15 por boleto pago / parcela. */
export const BOLETO_DEVELOPER_CENTS = envInt('FEE_BOLETO_DEVELOPER_CENTS') ?? 315;

export function feeFor(kind: ChargeKind, tier: FeeTier = 'platform') {
  const full = FEES[kind];
  if (tier === 'owner') return kind === 'pix' ? PIX_OWNER_CENTS : full;
  if (tier !== 'developer') return full;
  if (kind === 'pix') return halfUp(full);
  if (kind === 'boleto') return BOLETO_DEVELOPER_CENTS;
  return full;
}

/** Faixa de taxa do lojista, lida do store (getMerchant). Sem lojista ou sem faixa: 'platform'. */
export async function feeTierOf(store: { getMerchant(id: string): Promise<{ feeTier?: FeeTier | null } | null> }, merchantId: string): Promise<FeeTier> {
  const m = await store.getMerchant(merchantId).catch(() => null);
  return tierOrDefault(m?.feeTier);
}

/**
 * Taxas da InfinitePay no Link de Pagamento / Checkout, plano "em 1 dia útil",
 * Visa, Mastercard, Elo e Amex (infinitepay.io/taxas, conferido em 03/12/2026).
 * Índice = número de parcelas (1 = à vista). O Checkout não aceita débito.
 */
export const INFINITEPAY_CARD_RATES: Record<number, number> = {
  1: 0.0420, 2: 0.0609, 3: 0.0701, 4: 0.0791, 5: 0.0880, 6: 0.0967,
  7: 0.1259, 8: 0.1342, 9: 0.1425, 10: 0.1506, 11: 0.1587, 12: 0.1666,
};

/** Margem da Vertal sobre a taxa do cartão: 0,40 = +40% em cima da taxa da InfinitePay. */
export const CARD_MARKUP = envNum('FEE_CARD_MARKUP') ?? 0.40;

/** Margem do cartão por faixa: plataforma 40%, desenvolvedor 20%. */
export const cardMarkup = (tier: FeeTier = 'platform') => (tier === 'developer' ? CARD_MARKUP * (1 - DEVELOPER_DISCOUNT) : CARD_MARKUP);

/** Taxa total do cartão (InfinitePay + margem), em fração do valor. Só crédito (o Checkout não aceita débito). */
export function cardRate(installments = 1, tier: FeeTier = 'platform') {
  const n = Math.min(12, Math.max(1, Math.round(installments || 1)));
  return INFINITEPAY_CARD_RATES[n] * (1 + cardMarkup(tier));
}

/** Taxa Dona Maria Pay de uma venda no cartão, em centavos (arredonda para cima). */
export const cardFeeFor = (amountCents: number, installments = 1, tier: FeeTier = 'platform') =>
  Math.ceil(Math.round(amountCents * cardRate(installments, tier) * 1e6) / 1e6);

export const isCardCapture = (m?: string) => !!m && /card|cart|credit|debit/i.test(m);

const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (r: number) => (r * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';

/**
 * Tabela pública (/fees, /v1/fees, MCP mariapay://fees). fee/feeFormatted = faixa 'platform' (cheia, como antes);
 * developerFee/developerFeeFormatted = faixa 'developer' (API key própria).
 */
export function feeTable() {
  const fixed = (Object.keys(FEES) as ChargeKind[]).map(k => ({
    method: k as string,
    provider: PROVIDERS[k],
    fee: feeFor(k, 'platform'), feeFormatted: brl(feeFor(k, 'platform')),
    developerFee: feeFor(k, 'developer'), developerFeeFormatted: brl(feeFor(k, 'developer')),
    chargedWhen: 'pago',
  } as { method: string; provider: string; fee: number; feeFormatted: string; developerFee: number; developerFeeFormatted: string; chargedWhen: string; installments?: number; providerRate?: string }));
  const card = Array.from({ length: 12 }, (_, i) => i + 1).map(n => ({
    method: n === 1 ? 'credit_card' : `credit_card_${n}x`,
    provider: PROVIDERS.credit_card,
    fee: Math.round(cardRate(n, 'platform') * 10000) / 100, // em %
    feeFormatted: pct(cardRate(n, 'platform')),
    developerFee: Math.round(cardRate(n, 'developer') * 10000) / 100,
    developerFeeFormatted: pct(cardRate(n, 'developer')),
    chargedWhen: 'pago',
    installments: n,
    providerRate: pct(INFINITEPAY_CARD_RATES[n]),
  }));
  return [...fixed, ...card];
}
