import { WOOVI_MIN_EXPIRES_IN, wooviClient, type WooviClient, type WooviEnv, type WooviFetch } from '../providers/woovi.js';
import { ProviderError, isRetryableStatus, type GatewayChargeInput, type GatewayStatus, type PixAutomaticoInput, type PixGateway, type PixRoute, type SplitItem, type WooviCredentials } from './types.js';

/**
 * Woovi no roteador: QR dinâmico devolvido para dentro do nosso app (com a nossa marca), split e Pix Automático.
 * Usa o mesmo cliente da Woovi que a Dona Maria Pay já tem (src/providers/woovi.ts), mas com o AppID do lojista
 * (conta própria) ou com o AppID da plataforma + split para a subconta do lojista.
 *
 * - Cobrança: POST /api/v1/charge (correlationID = txid da Dona Maria Pay), splits [{ pixKey, value, splitType }]
 * - Status: GET /api/v1/charge/:correlationID (COMPLETED = pago); endToEndId nas transações
 * - Pix Automático: POST /api/v1/subscriptions com type PIX_RECURRING (jornada 3, PAYMENT_ON_APPROVAL)
 * - Webhook OPENPIX:CHARGE_COMPLETED assinado (RSA) — conferido na rota /psp/woovi/:token que já existe
 * Split e subconta precisam ser liberados pelo suporte da Woovi na conta.
 * Docs: https://developers.woovi.com/docs/charge/how-to-create-charge-with-split-to-subbaccount-using-api
 *       https://developers.woovi.com/docs/pix-automatic/pix-automatic-how-to-create
 */

const digits = (v?: string | null) => (v ?? '').replace(/\D/g, '');
const enc = encodeURIComponent;

function wrap(e: unknown, what: string): never {
  if (e instanceof ProviderError) throw e;
  const err = e as Error & { status?: number; detail?: string; name?: string };
  const timeout = err.name === 'TimeoutError' || err.name === 'AbortError';
  throw new ProviderError('woovi', `Woovi (${what}): ${err.detail ?? err.message}`, timeout || isRetryableStatus(err.status), err.status);
}

export function wooviGateway(creds: WooviCredentials, opts: { env: WooviEnv; platformAppId?: string; fetch?: WooviFetch; baseUrl?: string }): PixGateway {
  const own = 'appId' in creds;
  const appId = own ? creds.appId : opts.platformAppId;
  if (!appId) throw new ProviderError('woovi', 'Woovi em modo subconta exige o AppID da plataforma (PIX_ROUTER_WOOVI_APP_ID ou WOOVI_APP_ID)', false);
  const client: WooviClient = wooviClient({ env: opts.env, appId, fetch: opts.fetch, baseUrl: opts.baseUrl });

  function splitsFor(i: GatewayChargeInput) {
    const extra: SplitItem[] = i.split ?? [];
    const out = extra.map(s => ({ pixKey: s.pixKey, value: s.amountCents, splitType: s.type ?? 'SPLIT_SUB_ACCOUNT' }));
    if (!own) {
      // subconta: o lojista recebe o valor menos a taxa da plataforma e menos os outros splits; a taxa fica na conta principal
      const sellerShare = i.amountCents - i.platformFeeCents - extra.reduce((s, x) => s + x.amountCents, 0);
      if (sellerShare <= 0) throw new ProviderError('woovi', 'Os splits e a taxa somam mais que o valor da cobrança', false);
      out.unshift({ pixKey: (creds as { subaccountPixKey: string }).subaccountPixKey, value: sellerShare, splitType: 'SPLIT_SUB_ACCOUNT' });
    }
    const total = out.reduce((s, x) => s + x.value, 0);
    if (total > i.amountCents) throw new ProviderError('woovi', 'A soma dos splits passa do valor da cobrança', false);
    return out;
  }

  return {
    provider: 'woovi',
    capabilities: { inAppQr: true, split: true, pixAutomatico: true },

    async createCharge(i) {
      const body: Record<string, unknown> = { correlationID: i.reference, value: i.amountCents, expiresIn: Math.max(WOOVI_MIN_EXPIRES_IN, i.expiresIn) };
      if (i.description) body.comment = i.description.slice(0, 140);
      const doc = digits(i.payer?.taxId);
      if (i.payer?.name && (doc.length === 11 || doc.length === 14 || i.payer.email)) {
        body.customer = { name: i.payer.name.slice(0, 200), ...(doc.length === 11 || doc.length === 14 ? { taxID: doc } : {}), ...(i.payer.email ? { email: i.payer.email } : {}) };
      }
      const splits = splitsFor(i);
      if (splits.length) body.splits = splits;
      let r: any;
      try { r = await client.call('POST', '/api/v1/charge?return_existing=true', body); } catch (e) { wrap(e, 'cobrança'); }
      const ch = r.charge ?? r;
      const brCode = r.brCode ?? ch.brCode ?? ch.paymentMethods?.pix?.brCode;
      if (!brCode) throw new ProviderError('woovi', 'Woovi não devolveu o Pix copia e cola', true);
      return { provider: 'woovi', providerRef: i.reference, brCode, paymentUrl: ch.paymentLinkUrl ?? undefined, providerData: { mode: own ? 'own_account' : 'subaccount' } };
    },

    async checkStatus(route: PixRoute): Promise<GatewayStatus | null> {
      let ch: any;
      try { const r = await client.call('GET', `/api/v1/charge/${enc(route.providerRef)}`); ch = r.charge ?? r; } catch (e) { wrap(e, 'consulta'); }
      if (ch.status !== 'COMPLETED') return { paid: false, amountCents: ch.value != null ? Number(ch.value) : undefined };
      const t = await client.call('GET', `/api/v1/transaction?charge=${enc(route.providerRef)}`).catch(() => null);
      const list: any[] = t?.transactions ?? [];
      const e2e = (list.find(x => x.endToEndId && (x.type ?? 'PAYMENT') === 'PAYMENT') ?? list.find(x => x.endToEndId))?.endToEndId;
      return { paid: true, amountCents: ch.value != null ? Number(ch.value) : undefined, paidAmountCents: ch.value != null ? Number(ch.value) : undefined, endToEndId: e2e, captureMethod: 'pix' };
    },

    async cancel(route) {
      try { await client.call('DELETE', `/api/v1/charge/${enc(route.providerRef)}`); } catch (e) { wrap(e, 'cancelamento'); }
    },

    async createPixAutomatico(i: PixAutomaticoInput) {
      const a = i.customer.address;
      const ph = digits(i.customer.cellphone);
      const body = {
        name: 'Pix Automático',
        value: i.amountCents,
        correlationID: i.reference,
        comment: i.contract.slice(0, 29),
        frequency: i.frequency,
        type: 'PIX_RECURRING',
        pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL', retryPolicy: 'NON_PERMITED' },
        // jornada 3: a data precisa ser hoje (Brasília)
        dayGenerateCharge: Number(new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(8, 10)),
        dayDue: i.dayDue,
        customer: {
          name: i.customer.name.slice(0, 200), taxID: digits(i.customer.taxId),
          ...(i.customer.email ? { email: i.customer.email } : {}),
          ...(ph.length >= 10 ? { phone: ph.length <= 11 ? `55${ph}` : ph } : {}),
          address: { zipcode: digits(a.zipCode), street: a.street, number: a.number, neighborhood: a.neighborhood, city: a.city, state: a.state.toUpperCase(), ...(a.complement ? { complement: a.complement } : {}) },
        },
      };
      let r: any;
      try { r = await client.call('POST', '/api/v1/subscriptions', body); } catch (e) { wrap(e, 'Pix Automático'); }
      const s = r.subscription ?? r;
      return {
        provider: 'woovi', providerRef: i.reference, emv: s.pixRecurring?.emv ?? null, paymentUrl: s.paymentLinkUrl ?? null,
        status: String(s.pixRecurring?.status ?? s.status ?? 'CREATED'), recurrencyId: s.pixRecurring?.recurrencyId ?? null,
      };
    },
  };
}

/** Cria a subconta do lojista na conta Woovi da plataforma (POST /api/v1/subaccount). A Woovi confere se a chave Pix existe. */
export async function createWooviSubaccount(name: string, pixKey: string, opts: { env: WooviEnv; platformAppId: string; fetch?: WooviFetch; baseUrl?: string }) {
  const client = wooviClient({ env: opts.env, appId: opts.platformAppId, fetch: opts.fetch, baseUrl: opts.baseUrl });
  try { return await client.call('POST', '/api/v1/subaccount', { name: name.slice(0, 120), pixKey }); } catch (e) { wrap(e, 'subconta'); }
}
