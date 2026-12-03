// Taxas Dona Maria Pay — Pix e boleto: fixas por transação paga, em centavos.
// Cartão (link/Checkout InfinitePay): a taxa da InfinitePay + 40% em cima dela (margem Vertal).
const envInt = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);
const envNum = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);

export const FEES = {
  pix: envInt('FEE_PIX_CENTS') ?? 50,        // R$ 0,50
  boleto: envInt('FEE_BOLETO_CENTS') ?? 349, // R$ 3,49
};

export type ChargeKind = keyof typeof FEES;

export const feeFor = (kind: ChargeKind) => FEES[kind];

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

/** Taxa total do cartão (InfinitePay + margem), em fração do valor. Débito usa a taxa à vista. */
export function cardRate(installments = 1) {
  const n = Math.min(12, Math.max(1, Math.round(installments || 1)));
  return INFINITEPAY_CARD_RATES[n] * (1 + CARD_MARKUP);
}

/** Taxa Dona Maria Pay de uma venda no cartão, em centavos (arredonda para cima). */
export const cardFeeFor = (amountCents: number, installments = 1) =>
  Math.ceil(Math.round(amountCents * cardRate(installments) * 1e6) / 1e6);

export const isCardCapture = (m?: string) => !!m && /card|cart|credit|debit/i.test(m);

export function feeTable() {
  const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const pct = (r: number) => (r * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  const fixed: { method: string; fee: number; feeFormatted: string; chargedWhen: string; installments?: number; providerRate?: string }[] =
    (Object.keys(FEES) as ChargeKind[]).map(k => ({ method: k as string, fee: FEES[k], feeFormatted: brl(FEES[k]), chargedWhen: 'pago' }));
  const card = Array.from({ length: 12 }, (_, i) => i + 1).map(n => ({
    method: n === 1 ? 'credit_card' : `credit_card_${n}x`,
    fee: Math.round(cardRate(n) * 10000) / 100, // em %
    feeFormatted: pct(cardRate(n)),
    chargedWhen: 'pago',
    installments: n,
    providerRate: pct(INFINITEPAY_CARD_RATES[n]),
  }));
  return [...fixed, ...card];
}
