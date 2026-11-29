// Taxas SniperPay: 5% abaixo do AbacatePay (referência pública em abacatepay.com, nov/2026)
export const ABACATEPAY_FEES = { pix: 80, boleto: 250 } as const; // centavos por transação paga
export const DISCOUNT = 0.05;

const envInt = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);

export const FEES = {
  pix: envInt('FEE_PIX_CENTS') ?? Math.floor(ABACATEPAY_FEES.pix * (1 - DISCOUNT)),       // 76  → R$ 0,76
  boleto: envInt('FEE_BOLETO_CENTS') ?? Math.floor(ABACATEPAY_FEES.boleto * (1 - DISCOUNT)), // 237 → R$ 2,37
};

export type ChargeKind = keyof typeof FEES;

export const feeFor = (kind: ChargeKind) => FEES[kind];

export function feeTable() {
  const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return (Object.keys(FEES) as ChargeKind[]).map(k => ({
    method: k,
    sniperpay: FEES[k],
    sniperpayFormatted: brl(FEES[k]),
    abacatepay: ABACATEPAY_FEES[k],
    abacatepayFormatted: brl(ABACATEPAY_FEES[k]),
    savingPercent: Number((((ABACATEPAY_FEES[k] - FEES[k]) / ABACATEPAY_FEES[k]) * 100).toFixed(2)),
    chargedWhen: 'pago',
  }));
}
