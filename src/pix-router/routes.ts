import { timingSafeEqual } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { feeFor, feeTierOf } from '../fees.js';
import { newId, rand, type Mode } from '../ids.js';
import { isTaxId } from '../validate.js';
import type { Charge, Store } from '../store.js';
import { ROUTER_PROVIDERS, ProviderError, type RouteNeeds, type RouterProvider, type SplitItem, type GatewayStatus } from './types.js';
import { RouteRefused, type PixRouter, type RoutedCharge } from './router.js';
import { createWooviSubaccount } from './woovi.js';
import { registerWooviWebhook, wooviClient } from '../providers/woovi.js';

/** Corpo opcional "routing" das cobranças Pix (v1). Só é lido com o roteador ligado; desligado, é ignorado como antes. */
export const routingSchema = z.object({
  inAppQr: z.boolean().optional(),
  /** sinônimo de inAppQr: QR com a nossa marca dentro do app */
  brand: z.boolean().optional(),
  split: z.array(z.object({
    pixKey: z.string().min(1).max(77),
    amount: z.number().int().min(1),
    type: z.enum(['SPLIT_SUB_ACCOUNT', 'SPLIT_INTERNAL_TRANSFER', 'SPLIT_PARTNER']).optional(),
  })).max(10).optional(),
  /** aceita o link hospedado da InfinitePay se a Woovi não estiver disponível (só sem split) */
  allowHostedFallback: z.boolean().optional(),
}).strict();
export type RoutingInput = z.infer<typeof routingSchema>;

export const needsOf = (r?: RoutingInput): RouteNeeds => ({ inAppQr: !!(r?.inAppQr || r?.brand), split: !!r?.split?.length });

export interface RouterDeps {
  router: PixRouter;
  store: Store;
  baseUrl(): string;
  pspWebhookToken: string;
  markPaid(ch: Charge, endToEndId?: string, st?: GatewayStatus | null): Promise<Charge>;
  adminToken: string;
}

export interface RoutedPixInput {
  merchantId: string; mode: Mode; amount: number; description?: string | null; expiresIn: number;
  customer?: { name?: string; email?: string; taxId?: string; cellphone?: string } | null;
  needs: RouteNeeds; split?: SplitItem[]; allowHostedFallback?: boolean;
  /** campos extras da cobrança (v2: origin, checkoutId, externalId...) */
  charge?: Partial<Charge>;
}

/** Converte o erro do roteador em resposta para o lojista. */
export function routerHttpError(e: unknown): never {
  if (e instanceof RouteRefused) throw new HttpError(400, e.message);
  if (e instanceof ProviderError) {
    if (!e.retryable) throw new HttpError(400, e.message);
    throw new HttpError(502, 'Não foi possível gerar o Pix agora: provedores de pagamento indisponíveis. Tente de novo em instantes.');
  }
  throw e;
}

/**
 * Cria a cobrança pelo roteador e grava a cobrança (sp_charges) + a rota (sp_pix_routes).
 * null = loja fora do roteador → quem chamou segue o caminho antigo.
 */
export async function createRoutedPix(d: RouterDeps, o: RoutedPixInput): Promise<{ ch: Charge; routed: RoutedCharge } | null> {
  if (o.mode !== 'live' || !d.router.allowed(o.merchantId)) return null;
  const base = d.baseUrl();
  if (!base || !d.pspWebhookToken) throw new HttpError(500, 'Roteador Pix ligado sem PUBLIC_URL e PSP_WEBHOOK_TOKEN');
  const id = newId('pix_char');
  const reference = rand(32);
  const fee = feeFor('pix', await feeTierOf(d.store, o.merchantId), o.amount);
  let routed: RoutedCharge | null;
  try {
    routed = await d.router.createCharge(o.merchantId, o.mode, {
      reference, amountCents: o.amount, description: o.description ?? undefined, expiresIn: o.expiresIn,
      payer: o.customer ?? undefined, split: o.split,
      returnUrl: `${base}/pay/${id}/retorno`,
      webhookUrl: `${base}/psp/infinitepay/${d.pspWebhookToken}`,
      platformFeeCents: fee,
    }, o.needs, o.allowHostedFallback);
  } catch (e) { routerHttpError(e); }
  if (!routed) return null;
  const now = new Date();
  const ch: Charge = {
    id, merchantId: o.merchantId, mode: o.mode, kind: 'pix', provider: routed.provider, txid: reference,
    // a taxa da Dona Maria Pay continua registrada, mas na InfinitePay/conta própria Woovi o dinheiro cai direto na loja:
    // a taxa precisa ser cobrada à parte (só a subconta Woovi retém na hora). Ver docs/PIX-ROUTER.md.
    amount: o.amount, fee, description: o.description ?? null, status: 'PENDING', brCode: routed.brCode ?? '', boleto: null,
    customer: o.customer ?? null, metadata: null, endToEndId: null,
    expiresAt: new Date(now.getTime() + o.expiresIn * 1000), paidAt: null, createdAt: now,
    ...o.charge,
  };
  await d.store.createCharge(ch);
  await d.router.saveRoute({
    chargeId: id, merchantId: o.merchantId, kind: 'charge', provider: routed.provider, providerRef: reference,
    paymentUrl: routed.paymentUrl ?? null, reason: routed.reason, attempts: routed.attempts, providerData: routed.providerData ?? null,
    createdAt: now, updatedAt: now,
  });
  return { ch, routed };
}

/** Rotas novas, montadas só com o roteador ligado: admin das contas, webhook e retorno da InfinitePay, Pix Automático. */
export function mountPixRouterRoutes(app: Hono<any>, d: RouterDeps) {
  const pending = new Set<Promise<unknown>>();

  // ---------- Admin: contas dos provedores por lojista (ADMIN_TOKEN) ----------
  const admin = async (c: Context, next: () => Promise<void>) => {
    const got = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '');
    const want = Buffer.from(d.adminToken);
    if (!d.adminToken || got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ data: null, error: 'forbidden' }, 403);
    await next();
  };
  app.use('/admin/pix-router/*', admin);
  const providerParam = (c: Context): RouterProvider => {
    const p = c.req.param('provider') as RouterProvider;
    if (!ROUTER_PROVIDERS.includes(p)) throw new HttpError(400, 'provider deve ser infinitepay ou woovi');
    return p;
  };
  const modeOf = (v: unknown): Mode => (v === 'test' ? 'test' : 'live');

  app.get('/admin/pix-router/merchants/:id/accounts', async c => {
    if (!(await d.store.getMerchant(c.req.param('id')))) throw new HttpError(404, 'Lojista não encontrado');
    return c.json({ data: await d.router.listAccounts(c.req.param('id')), error: null });
  });

  // Corpo: { mode?: "live", credentials: { handle, apiKey? } | { appId } | { subaccountPixKey, subaccountName? },
  //          createSubaccount?: true (Woovi subconta), registerWebhook?: true (Woovi conta própria) }
  // As credenciais nunca voltam na resposta.
  app.put('/admin/pix-router/merchants/:id/accounts/:provider', async c => {
    const provider = providerParam(c);
    const m = await d.store.getMerchant(c.req.param('id'));
    if (!m) throw new HttpError(404, 'Lojista não encontrado');
    const b = (await c.req.json().catch(() => ({}))) as { mode?: string; credentials?: unknown; createSubaccount?: boolean; registerWebhook?: boolean };
    const mode = modeOf(b.mode);
    let saved;
    try { saved = await d.router.putAccount(m.id, mode, provider, b.credentials); } catch (e) { throw new HttpError(400, (e as Error).message); }
    const extra: Record<string, unknown> = {};
    const w = d.router.woovi;
    const creds = (b.credentials ?? {}) as Record<string, string>;
    if (provider === 'woovi' && b.createSubaccount && creds.subaccountPixKey) {
      if (!w.platformAppId) throw new HttpError(400, 'Subconta exige PIX_ROUTER_WOOVI_APP_ID (AppID da conta Woovi da plataforma)');
      try { await createWooviSubaccount(creds.subaccountName || m.name, creds.subaccountPixKey, { env: w.env, platformAppId: w.platformAppId, fetch: w.fetch, baseUrl: w.baseUrl }); extra.subaccount = 'created'; }
      catch (e) { extra.subaccount = `não criada: ${(e as Error).message}`; }
    }
    if (provider === 'woovi' && b.registerWebhook && creds.appId) {
      try {
        const r = await registerWooviWebhook(`${d.baseUrl()}/psp/woovi/${d.pspWebhookToken}`, wooviClient({ env: w.env, appId: creds.appId, fetch: w.fetch, baseUrl: w.baseUrl }));
        extra.webhook = r.created.length ? 'registered' : 'already_registered';
      } catch (e) { extra.webhook = `não cadastrado: ${(e as Error).message}`; }
    }
    return c.json({ data: { ...saved, ...extra }, error: null });
  });

  app.delete('/admin/pix-router/merchants/:id/accounts/:provider', async c => {
    const ok = await d.router.deleteAccount(c.req.param('id'), modeOf(c.req.query('mode')), providerParam(c));
    return c.json({ data: { deleted: ok }, error: null }, ok ? 200 : 404);
  });

  // Simulação da escolha (sem rede): ?inAppQr=1&split=1&pixAutomatico=1&allowHostedFallback=1
  app.get('/admin/pix-router/merchants/:id/plan', async c => {
    const f = (k: string) => ['1', 'true'].includes(c.req.query(k) ?? '');
    const plan = await d.router.plan(c.req.param('id'), modeOf(c.req.query('mode')), { inAppQr: f('inAppQr'), split: f('split'), pixAutomatico: f('pixAutomatico') }, f('allowHostedFallback'));
    return c.json({ data: { allowed: d.router.allowed(c.req.param('id')), plan: plan ?? { ok: true, order: [], reason: 'loja sem contas no roteador: caminho antigo' } }, error: null });
  });

  // ---------- InfinitePay: webhook (sem assinatura) ----------
  // Token na URL + confirmação obrigatória no POST /payment_check antes de qualquer baixa.
  // 200 quando processou (ou não é nosso); 400 quando a confirmação falhou e vale a InfinitePay reenviar.
  app.post('/psp/infinitepay/:token', async c => {
    if (!d.pspWebhookToken || c.req.param('token') !== d.pspWebhookToken) throw new HttpError(403, 'forbidden');
    const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const orderNsu = String(b?.order_nsu ?? '');
    const slug = String(b?.invoice_slug ?? b?.slug ?? '');
    const transactionNsu = String(b?.transaction_nsu ?? '');
    if (!orderNsu) return c.json({ ok: true });
    const ch = await d.store.getChargeByTxid(orderNsu);
    if (!ch || ch.provider !== 'infinitepay' || ch.mode !== 'live') return c.json({ ok: true });
    if (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') return c.json({ ok: true }); // pago depois de expirar: o dinheiro entrou
    if (slug && transactionNsu) await d.router.rememberProviderData(ch.id, { invoice_slug: slug, transaction_nsu: transactionNsu });
    const job = (async () => {
      const st = await d.router.statusFor(ch);
      if (st?.paid) await d.markPaid(ch, st.endToEndId, st);
      return st;
    })();
    pending.add(job); job.finally(() => pending.delete(job)).catch(() => {});
    try { await job; } catch (e) {
      console.error('[infinitepay webhook]', (e as Error).message);
      return c.json({ ok: false, error: 'confirmação indisponível' }, 400);
    }
    return c.json({ ok: true });
  });

  // ---------- InfinitePay: volta do comprador (redirect_url) ----------
  // Os parâmetros da URL NUNCA dão baixa sozinhos: só servem para chamar o payment_check.
  app.get('/pay/:id/retorno', async c => {
    const id = c.req.param('id');
    const ch = await d.store.getChargePublic(id);
    if (!ch) return c.text('Cobrança não encontrada', 404);
    const q = (k: string) => c.req.query(k) ?? '';
    if (ch.provider === 'infinitepay' && ch.status === 'PENDING' && q('order_nsu') === ch.txid && q('slug') && q('transaction_nsu')) {
      await d.router.rememberProviderData(ch.id, { invoice_slug: q('slug'), transaction_nsu: q('transaction_nsu') });
      const st = await d.router.statusFor(ch).catch(e => { console.error('[infinitepay retorno]', (e as Error).message); return null; });
      if (st?.paid) await d.markPaid(ch, st.endToEndId, st);
    }
    return c.redirect(`/pay/${id}`);
  });

  // ---------- Pix Automático (Woovi) ----------
  const autoSchema = z.object({
    amount: z.number().int().min(100).max(100_000_000),
    frequency: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMIANNUALLY', 'ANNUALLY']).default('MONTHLY'),
    contract: z.string().min(1).max(29),
    dayDue: z.number().int().min(1).max(30).default(3),
    customer: z.object({
      name: z.string().min(2).max(200), taxId: z.string().refine(isTaxId, 'CPF ou CNPJ inválido'), email: z.string().email().optional(), cellphone: z.string().max(20).optional(),
      address: z.object({ zipCode: z.string().max(12), street: z.string().min(1).max(200), number: z.string().min(1).max(20), neighborhood: z.string().min(1).max(120), city: z.string().min(1).max(120), state: z.string().length(2), complement: z.string().max(120).optional() }),
    }),
  });
  app.post('/v1/pix/automatico', async c => {
    const r = autoSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!r.success) throw new HttpError(400, r.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    const mode = c.get('mode') as Mode;
    const merchantId = c.get('merchantId') as string;
    if (mode !== 'live') throw new HttpError(400, 'Pix Automático só com chave sp_live_ (use a Woovi sandbox com PIX_ROUTER_WOOVI_ENV=sandbox para testar)');
    const id = newId('pixaut');
    const reference = rand(32);
    let res;
    try { res = await d.router.createPixAutomatico(merchantId, mode, { reference, amountCents: r.data.amount, frequency: r.data.frequency, contract: r.data.contract, dayDue: r.data.dayDue, customer: r.data.customer }); }
    catch (e) { routerHttpError(e); }
    const now = new Date();
    await d.router.saveRoute({ chargeId: id, merchantId, kind: 'pix_automatico', provider: res.provider, providerRef: reference, paymentUrl: res.paymentUrl, reason: res.reason, attempts: [{ provider: 'woovi', ok: true, ms: 0 }], providerData: { recurrencyId: res.recurrencyId, status: res.status }, createdAt: now, updatedAt: now });
    return c.json({ data: { id, status: res.status, emv: res.emv, paymentUrl: res.paymentUrl, amount: r.data.amount, frequency: r.data.frequency, note: 'O pagador aprova a recorrência no app do banco ao pagar o QR. As parcelas seguintes ainda não viram cobranças na Dona Maria Pay (próximo passo).' }, error: null }, 201);
  });

  return { settle: () => Promise.all([...pending]) };
}
