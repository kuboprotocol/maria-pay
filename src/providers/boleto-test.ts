import { addMonths, barcodeToLine, buildBarcode, splitInstallments } from '../boleto.js';
import { rand } from '../ids.js';
import type { BoletoProvider, BoletoResult } from './types.js';

/** Boleto de teste: código de barras e linha digitável com dígitos verificadores válidos (banco 000 = fictício). */
export function testBoletoProvider(): BoletoProvider {
  const make = (amount: number, dueDate: string): BoletoResult => {
    const barcode = buildBarcode('000', amount, dueDate, String(Date.now()).slice(-13) + String(Math.floor(Math.random() * 1e12)).padStart(12, '0'));
    return { providerChargeId: `test_${rand(16)}`, amount, dueDate, barcode, digitableLine: barcodeToLine(barcode), pdfUrl: null, brCode: null };
  };
  return {
    name: 'test',
    async createBoleto(i) { return make(i.amountCents, i.dueDate); },
    async createCarnet(i) {
      const parts = splitInstallments(i.totalCents, i.installments);
      return { carnetId: `carnet_test_${rand(12)}`, pdfUrl: null, parcels: parts.map((v, n) => make(v, addMonths(i.firstDueDate, n))) };
    },
    async getStatus() { return null; },
  };
}
