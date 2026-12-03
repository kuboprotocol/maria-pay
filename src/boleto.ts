// Utilitários de boleto (padrão FEBRABAN): código de barras de 44 dígitos e linha digitável de 47

/** Valor mínimo de um boleto (e de cada parcela do carnê) na Dona Maria Pay: R$ 10,00. Decisão do dono, 03/12/2026. */
export const BOLETO_MIN_CENTS = 1000;
export const BOLETO_MIN_MESSAGE = 'Boleto a partir de R$ 10,00';
/** Menor parcela de um carnê dividido por splitInstallments (o resto vai para a primeira). */
export const minInstallment = (totalCents: number, n: number) => Math.floor(totalCents / n);

export function mod10(num: string): number {
  let sum = 0, w = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    let p = Number(num[i]) * w;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    sum += p; w = w === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

export function mod11Barcode(num43: string): number {
  let sum = 0, w = 2;
  for (let i = num43.length - 1; i >= 0; i--) { sum += Number(num43[i]) * w; w = w === 9 ? 2 : w + 1; }
  const dv = 11 - (sum % 11);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** Fator de vencimento, já com a reinicialização em 22/02/2025 (fator 1000). */
export function dueFactor(dueDate: string): string {
  const base = Date.UTC(1997, 9, 7);
  const [y, m, d] = dueDate.split('-').map(Number);
  let days = Math.round((Date.UTC(y, m - 1, d) - base) / 86_400_000);
  if (days > 9999) days = ((days - 10000) % 9000) + 1000;
  return String(days).padStart(4, '0');
}

export function buildBarcode(bank: string, amountCents: number, dueDate: string, freeField25: string): string {
  const partial = bank.padStart(3, '0') + '9' + dueFactor(dueDate) + String(amountCents).padStart(10, '0') + freeField25.padStart(25, '0');
  // DV entra na posição 5
  const dv = mod11Barcode(partial);
  return partial.slice(0, 4) + dv + partial.slice(4);
}

export function barcodeToLine(bc: string): string {
  const f1 = bc.slice(0, 4) + bc.slice(19, 24);
  const f2 = bc.slice(24, 34);
  const f3 = bc.slice(34, 44);
  const c1 = f1 + mod10(f1), c2 = f2 + mod10(f2), c3 = f3 + mod10(f3);
  return `${c1.slice(0, 5)}.${c1.slice(5)} ${c2.slice(0, 5)}.${c2.slice(5)} ${c3.slice(0, 5)}.${c3.slice(5)} ${bc[4]} ${bc.slice(5, 19)}`;
}

export function isValidBarcode(bc: string): boolean {
  return /^\d{44}$/.test(bc) && mod11Barcode(bc.slice(0, 4) + bc.slice(5)) === Number(bc[4]);
}

/** Divide um total em N parcelas; o resto de centavos vai para a primeira. */
export function splitInstallments(totalCents: number, n: number): number[] {
  const base = Math.floor(totalCents / n);
  const out = Array(n).fill(base);
  out[0] += totalCents - base * n;
  return out;
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}
