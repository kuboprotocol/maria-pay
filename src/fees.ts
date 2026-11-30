// Taxas Dona Maria Pay — fixas por transação paga, em centavos
const envInt = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);

export const FEES = {
  pix: envInt('FEE_PIX_CENTS') ?? 99,       // R$ 0,99
  boleto: envInt('FEE_BOLETO_CENTS') ?? 349, // R$ 3,49
};

export type ChargeKind = keyof typeof FEES;

export const feeFor = (kind: ChargeKind) => FEES[kind];

export function feeTable() {
  const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return (Object.keys(FEES) as ChargeKind[]).map(k => ({
    method: k,
    fee: FEES[k],
    feeFormatted: brl(FEES[k]),
    chargedWhen: 'pago',
  }));
}
