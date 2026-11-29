import { config } from '../config.js';
import { barcodeToLine } from '../boleto.js';
import type { BoletoCustomer, BoletoInput, BoletoProvider, BoletoResult } from './types.js';

function efiCobrancas() {
  const base = config.efi.sandbox ? 'https://cobrancas-h.api.efipay.com.br' : 'https://cobrancas.api.efipay.com.br';
  let token: { value: string; exp: number } | null = null;

  async function auth() {
    if (token && token.exp > Date.now() + 30_000) return token.value;
    const basic = Buffer.from(`${config.efi.clientId}:${config.efi.clientSecret}`).toString('base64');
    const res = await fetch(`${base}/v1/authorize`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials' }),
    });
    if (!res.ok) throw new Error(`Efí cobranças auth: ${res.status} ${await res.text()}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return token.value;
  }

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await auth()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || (j.code && j.code !== 200)) throw new Error(`Efí ${method} ${path}: ${res.status} ${JSON.stringify(j)}`);
    return j.data;
  }
  return { call };
}

/** Efí Bank — API de Cobranças (boleto, bolepix e carnê). OAuth simples, sem mTLS. */
export function efiBoletoProvider(): BoletoProvider {
  const { call } = efiCobrancas();

  const customer = (c: BoletoCustomer) => {
    const doc = c.taxId.replace(/\D/g, '');
    const phone = c.cellphone?.replace(/\D/g, '').replace(/^55/, '');
    return {
      ...(doc.length === 14 ? { juridical_person: { corporate_name: c.name, cnpj: doc } } : { name: c.name, cpf: doc }),
      ...(c.email ? { email: c.email } : {}),
      ...(phone ? { phone_number: phone } : {}),
    };
  };

  const notificationUrl = () =>
    config.publicUrl && config.pspWebhookToken ? `${config.publicUrl.replace(/\/$/, '')}/psp/efi-boleto/${config.pspWebhookToken}` : undefined;

  const configurations = (i: Pick<BoletoInput, 'finePercent' | 'interestMonthly'>) => {
    const c: any = {};
    if (i.finePercent) c.fine = Math.round(i.finePercent * 100);               // 2% = 200
    if (i.interestMonthly) c.interest = Math.round((i.interestMonthly / 30) * 1000); // ao dia, em milésimos de %
    return Object.keys(c).length ? c : undefined;
  };

  const toResult = (d: any, amount: number, dueDate: string): BoletoResult => ({
    providerChargeId: String(d.charge_id),
    amount,
    dueDate: d.expire_at ?? dueDate,
    barcode: String(d.barcode ?? '').replace(/\D/g, ''),
    digitableLine: d.barcode && /^\d{44}$/.test(String(d.barcode).replace(/\D/g, '')) ? barcodeToLine(String(d.barcode).replace(/\D/g, '')) : String(d.barcode ?? ''),
    pdfUrl: d.pdf?.charge ?? d.billet_link ?? d.link ?? null,
    brCode: d.pix?.qrcode ?? null,
  });

  return {
    name: 'efi',
    async createBoleto(i) {
      const d = await call('POST', '/v1/charge/one-step', {
        items: [{ name: i.description.slice(0, 255), value: i.amountCents, amount: 1 }],
        metadata: { custom_id: i.customId, notification_url: notificationUrl() },
        payment: { banking_billet: { expire_at: i.dueDate, customer: customer(i.customer), message: i.description.slice(0, 80), configurations: configurations(i) } },
      });
      return toResult(d, i.amountCents, i.dueDate);
    },
    async createCarnet(i) {
      const d = await call('POST', '/v1/carnet', {
        items: [{ name: i.description.slice(0, 255), value: i.totalCents, amount: 1 }],
        customer: customer(i.customer),
        expire_at: i.firstDueDate,
        repeats: i.installments,
        split_items: true,
        message: i.description.slice(0, 80),
        configurations: configurations(i),
        metadata: { custom_id: i.customId, notification_url: notificationUrl() },
      });
      return {
        carnetId: String(d.carnet_id),
        pdfUrl: d.pdf?.carnet ?? d.carnet_link ?? d.link ?? null,
        parcels: (d.charges as any[]).sort((a, b) => a.parcel - b.parcel).map(p => toResult(p, Number(p.value), p.expire_at)),
      };
    },
    async getStatus(id) {
      const d = await call('GET', `/v1/charge/${id}`);
      return { paid: ['paid', 'settled'].includes(d.status) };
    },
    async cancel(id) {
      await call('PUT', `/v1/charge/${id}/cancel`);
    },
  };
}

/** Resolve um token de notificação da Efí em mudanças de status. */
export async function efiResolveNotification(token: string): Promise<{ chargeId: string; paid: boolean }[]> {
  const data = await efiCobrancas().call('GET', `/v1/notification/${encodeURIComponent(token)}`);
  return (data ?? []).map((e: any) => ({ chargeId: String(e.identifiers?.charge_id), paid: ['paid', 'settled'].includes(e.status?.current) }));
}
