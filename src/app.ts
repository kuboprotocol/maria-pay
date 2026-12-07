import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import QRCode from 'qrcode';
import { z } from 'zod';
import { BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE, minInstallment } from './boleto.js';
import { buildStaticBrCode } from './brcode.js';
import { adminRoutes } from './admin.js';
import { assetPaths, homePage, manifest, readAsset } from './brand.js';
import { checkoutPage } from './checkout.js';
import { docsPage } from './docs.js';
import { config } from './config.js';
import { FEES, feeFor, feeTable, feeTierOf, cardFeeFor, isCardCapture, type ChargeKind } from './fees.js';
import { generateWebhookSecret, hashKey, modeOfKey, newId, rand, type Mode } from './ids.js';
import { efiBoletoProvider, efiResolveNotification } from './providers/boleto-efi.js';
import { testBoletoProvider } from './providers/boleto-test.js';
import { efiProvider, registerEfiWebhook } from './providers/efi.js';
import { coraBoletoProvider, coraClient, coraPixProvider, type CoraClient } from './providers/cora.js';
import { interBoletoProvider, interClient, interPixProvider, type InterClient } from './providers/inter.js';
import { verifyWooviWebhook, wooviBoletoProvider, wooviClient, wooviPixProvider, type WooviClient } from './providers/woovi.js';
import { staticProvider } from './providers/static.js';
import type { BoletoProvider, BoletoResult, PixProvider } from './providers/types.js';
import type { Charge, Store } from './store.js';
import { isTaxId, pixKeyType, todaySP } from './validate.js';
import { dispatchWebhook, validateWebhookUrl } from './webhooks.js';
import { HttpError } from './errors.js';
import { hasPermission, rateLimiter } from './permissions.js';
import { createV2 } from './v2.js';
import { mountMcp } from './mcp.js';
import { mountWebApp } from './app-web.js';
import type { OAuthProvider, ProviderId } from './oauth.js';
import { APP_SESSION, type AppCaller } from './auth.js';
import { createPixel, type Pixel } from './vertal-pixel.js';
import { parseKey } from './pix-router/crypto.js';
import { createPixRouter, type PixRouter } from './pix-router/router.js';
import { createRoutedPix, mountPixRouterRoutes, needsOf, routingSchema, type RouterDeps } from './pix-router/routes.js';
import { MemoryRouterStore, type RouterStore } from './pix-router/store.js';
import { parseBrand, payBrandOf } from './white-label.js';
import { onPlanChargePaid, planConfig, type PlanConfig } from './plan.js';

type Vars = { merchantId: string; mode: Mode; permissions: string[] | null };
type C = Context<{ Variables: Vars }>;

export { HttpError };

export interface AppOptions {
  rateLimitPerSecond?: number;
  /** aceita URL de webhook http:// e localhost. Só para testes e modo memória; em produção, só HTTPS público. */
  allowInsecureWebhooks?: boolean;
  /** cliente da Cora já montado (os testes passam um com fetch falso) */
  coraClient?: CoraClient;
  /** cliente do Inter já montado (os testes passam um com fetch falso) */
  interClient?: InterClient;
  /** cliente da Woovi já montado (os testes passam um com fetch falso) */
  wooviClient?: WooviClient;
  /** provedores de Entrar com Google/GitMoon (padrão: do ambiente; os testes passam falsos) */
  oauthProviders?: Partial<Record<ProviderId, OAuthProvider>>;
  /** fetch para os provedores de login (os testes passam um falso) */
  oauthFetch?: typeof fetch;
  /** pixel da Vertal (padrão: do ambiente, desligado; os testes passam um com fetch falso) */
  pixel?: Pixel;
  /**
   * Roteador Pix InfinitePay + Woovi. Padrão: montado do ambiente só com PIX_ROUTER_ENABLED=true (e a chave de
   * cifragem); senão null e nada muda. Os testes passam um com fetch falso.
   */
  pixRouter?: PixRouter | null;
  /** onde o roteador guarda contas e rotas (index.ts passa o Postgres; padrão: memória) */
  pixRouterStore?: RouterStore;
  /** lojas que a conferência periódica dos Pix reais percorre quando o roteador é passado pelos testes */
  pollMerchantIds?: string[];
  /** Plano R$ 50 (padrão: do ambiente, PLAN_*; os testes passam a conta que recebe e o modo de teste) */
  plan?: Partial<PlanConfig>;
}

export function createApp(baseStore: Store, opts: AppOptions = {}) {
  const allowInsecureWebhooks = opts.allowInsecureWebhooks ?? config.allowInsecureWebhooks;
  const plan = planConfig(opts.plan);
  // Pixel da Vertal (desligado por padrão): cobrança criada (v1 e v2) vira InitiateCheckout, do lado do servidor.
  const pixel = opts.pixel ?? createPixel();
  const store: Store = pixel.on
    ? new Proxy(baseStore, {
        get(target, prop, recv) {
          if (prop !== 'createCharge') return Reflect.get(target, prop, recv);
          return async (ch: Charge) => {
            await target.createCharge(ch);
            pixel.track('InitiateCheckout', { merchantId: ch.merchantId, eventId: `ic_${ch.id}`, valueCents: ch.amount, paymentMethod: ch.kind, status: ch.mode, contentType: 'charge' });
          };
        },
      })
    : baseStore;
  // ---------- Provedores ----------
  const pix: Record<string, PixProvider> = {
    test: staticProvider(config.pixKey || 'teste@mariapay.dev', true),
    static: staticProvider(),
  };
  let cora: CoraClient | null = opts.coraClient ?? null;
  const getCora = () => (cora ??= coraClient());
  let inter: InterClient | null = opts.interClient ?? null;
  const getInter = () => (inter ??= interClient());
  let woovi: WooviClient | null = opts.wooviClient ?? null;
  const getWoovi = () => (woovi ??= wooviClient());
  const pixFor = (mode: Mode, name?: string): PixProvider => {
    if (mode === 'test') return pix.test;
    const n = name ?? config.pixProvider;
    if (n === 'efi') return (pix.efi ??= efiProvider());
    if (n === 'cora') return (pix.cora ??= coraPixProvider(getCora()));
    if (n === 'inter') return (pix.inter ??= interPixProvider(getInter()));
    if (n === 'woovi') return (pix.woovi ??= wooviPixProvider(getWoovi()));
    return pix.static;
  };
  const boletos: Record<string, BoletoProvider> = { test: testBoletoProvider() };
  const boletoFor = (mode: Mode, name?: string): BoletoProvider => {
    if (mode === 'test') return boletos.test;
    const n = name ?? config.boletoProvider;
    if (n === 'efi') return (boletos.efi ??= efiBoletoProvider());
    if (n === 'cora') return (boletos.cora ??= coraBoletoProvider(getCora()));
    if (n === 'inter') return (boletos.inter ??= interBoletoProvider(getInter()));
    if (n === 'woovi') return (boletos.woovi ??= wooviBoletoProvider(getWoovi()));
    throw new HttpError(501, 'Boleto em produção exige BOLETO_PROVIDER=inter, woovi, cora ou efi');
  };
  /** Pagamento simulado no PSP: só com chave live apontando para o ambiente de testes do PSP (stage da Cora, sandbox do Inter e da Woovi). */
  const testEnv = (name: string) =>
    name === 'cora' ? (opts.coraClient?.env ?? config.cora.env) === 'stage'
    : name === 'inter' ? (opts.interClient?.env ?? config.inter.env) === 'sandbox'
    : name === 'woovi' ? (opts.wooviClient?.env ?? config.woovi.env) === 'sandbox'
    : false;
  const liveSimulation = () => testEnv(config.pixProvider) || testEnv(config.boletoProvider);
  async function simulateLive(ch: Charge): Promise<Charge> {
    if (ch.kind === 'pix') {
      const p = pixFor('live', ch.provider);
      if (!p.simulatePayment) throw new HttpError(403, 'Disponível apenas com chave sp_test_');
      await p.simulatePayment(ch.txid);
    } else if (ch.boleto) {
      const p = boletoFor('live', ch.provider);
      if (!p.simulatePayment) throw new HttpError(403, 'Disponível apenas com chave sp_test_');
      await p.simulatePayment(ch.boleto.providerChargeId);
    }
    return refresh(ch); // confirma no PSP antes de marcar como pago
  }
  const merchantKey = async (merchantId: string, mode: Mode) => (await store.listPixKeys(merchantId, mode))[0]?.key;
  /**
   * Chave Pix do lojista + o nome dele para o BR Code (campo 59). Sem chave própria: undefined nos dois e vale a da
   * plataforma (PIX_KEY / teste@mariapay.dev) com PIX_MERCHANT_NAME, como antes.
   */
  const merchantPix = async (merchantId: string, mode: Mode): Promise<{ key?: string; name?: string }> => {
    const key = await merchantKey(merchantId, mode);
    if (!key) return {};
    const m = await store.getMerchant(merchantId);
    // marca branca: o nome cadastrado pelo lojista também vai no QR (sempre com a chave Pix dele)
    return { key, name: payBrandOf(m)?.name ?? m?.name };
  };
  // ---------- Roteador Pix (desligado por padrão) ----------
  const pixRouter: PixRouter | null = opts.pixRouter !== undefined ? opts.pixRouter : (() => {
    if (!config.pixRouter.enabled) return null;
    if (!config.pixRouter.credentialsKey) { console.error('[pix-router] PIX_ROUTER_ENABLED=true sem PIX_ROUTER_CREDENTIALS_KEY: roteador NÃO ligado'); return null; }
    return createPixRouter(opts.pixRouterStore ?? new MemoryRouterStore(), {
      merchantIds: config.pixRouter.merchantIds, credentialsKey: parseKey(config.pixRouter.credentialsKey), timeoutMs: config.pixRouter.timeoutMs,
      failover: config.pixRouter.failover, defaultProvider: config.pixRouter.defaultProvider,
      woovi: { env: config.pixRouter.wooviEnv, platformAppId: config.pixRouter.wooviPlatformAppId || undefined },
    });
  })();
  const routerDeps: RouterDeps | null = pixRouter && {
    router: pixRouter, store, baseUrl: () => baseUrl(), pspWebhookToken: config.pspWebhookToken, markPaid: (ch, e, st) => markPaid(ch, e, st),
    adminToken: config.adminToken,
  };
  /** v2: transparente precisa do QR na resposta (Woovi); checkout/link mostram a página /pay/:id (InfinitePay pode, redireciona). */
  const routePixV2 = routerDeps
    ? async (o: Parameters<NonNullable<Parameters<typeof createV2>[0]['routePix']>>[0]) => {
        const r = await createRoutedPix(routerDeps, {
          merchantId: o.merchantId, mode: o.mode, amount: o.amount, description: o.description, expiresIn: o.expiresIn, customer: o.customer,
          needs: { inAppQr: o.origin === 'transparent', split: !!o.split?.length },
          split: o.split?.map(s => ({ pixKey: s.subAccountId, amountCents: s.amount, type: 'SPLIT_SUB_ACCOUNT' as const })),
          charge: o.charge,
        });
        return r?.ch ?? null;
      }
    : undefined;
  const v2 = createV2({ store, pixFor, boletoFor, merchantKey, liveSimulation, simulateLive: ch => simulateLive(ch), baseUrl: () => baseUrl(), refresh: ch => refresh(ch), markPaid: (ch, e) => markPaid(ch, e), allowInsecureWebhooks, routePix: routePixV2, routerSplitsFor: routerDeps ? async (merchantId, mode) => mode === 'live' && pixRouter!.allowed(merchantId) && !!(await pixRouter!.plan(merchantId, mode, { split: true }))?.ok : undefined });

  const app = new Hono<{ Variables: Vars }>();
  // /app usa cookie de sessão: fica fora do CORS aberto (só a própria origem)
  const openCors = cors();
  app.use('*', (c, next) => (c.req.path === '/app' || c.req.path.startsWith('/app/') ? next() : openCors(c, next)));

  const ok = (data: unknown) => ({ data, error: null });
  const fail = (error: string) => ({ data: null, error });

  app.onError((err, c) => {
    const v2 = c.req.path.startsWith('/v2/');
    if (err instanceof HttpError) return c.json(v2 ? { data: null, success: false, error: err.message } : fail(err.message), err.status);
    console.error(err);
    return c.json(v2 ? { data: null, success: false, error: 'Erro interno' } : fail('Erro interno'), 500);
  });

  const body = async <T extends z.ZodTypeAny>(c: C, schema: T): Promise<z.infer<T>> => {
    const r = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!r.success) throw new HttpError(400, r.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    return r.data;
  };

  const baseUrl = () => config.publicUrl.replace(/\/$/, '');
  const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  const view = async (ch: Charge) => ({
    id: ch.id,
    kind: ch.kind,
    amount: ch.amount,
    fee: ch.fee,
    netAmount: ch.amount - ch.fee,
    status: ch.status,
    devMode: ch.mode === 'test',
    description: ch.description,
    brCode: ch.brCode || null,
    brCodeBase64: ch.brCode ? await QRCode.toDataURL(ch.brCode, { margin: 1, width: 400 }) : null,
    boleto: ch.boleto,
    paymentUrl: `${baseUrl()}/pay/${ch.id}`,
    customer: ch.customer,
    metadata: ch.metadata,
    endToEndId: ch.endToEndId,
    expiresAt: ch.expiresAt.toISOString(),
    paidAt: ch.paidAt?.toISOString() ?? null,
    createdAt: ch.createdAt.toISOString(),
  });

  async function notify(ch: Charge, event: string) {
    const m = await store.getMerchant(ch.merchantId);
    if (m) dispatchWebhook(m, event, await view(ch));
  }

  async function markPaid(ch: Charge, endToEndId?: string, st?: { captureMethod?: string; installments?: number; amountCents?: number } | null) {
    if (ch.status === 'PAID') return ch;
    // Pago no cartão pelo link da InfinitePay: taxa = taxa InfinitePay das parcelas + margem da faixa do lojista
    // (40% plataforma, 20% desenvolvedor; fees.ts), sobre o valor da venda.
    const fee = isCardCapture(st?.captureMethod)
      ? cardFeeFor(st?.amountCents ?? ch.amount, st?.installments ?? 1, await feeTierOf(store, ch.merchantId))
      : undefined;
    const u = await store.updateCharge(ch.id, { status: 'PAID', paidAt: new Date(), endToEndId: endToEndId ?? null, ...(fee != null ? { fee } : {}) });
    // Pixel (desligado por padrão): pagamento confirmado pelo webhook/consulta do PSP, do lado do servidor.
    pixel.track('Purchase', { merchantId: u.merchantId, eventId: `pay_${u.id}`, valueCents: u.amount, paymentMethod: u.kind, status: u.mode, contentType: 'charge' });
    // Mensalidade do Plano R$ 50 paga: ativa ou renova o plano da loja assinante (src/plan.ts). Nunca derruba a baixa.
    await onPlanChargePaid(store, u, plan).catch(e => console.error('[plano] falha ao ativar', u.id, e));
    if (u.origin && u.origin !== 'v1') await v2.onPaid(u); // cobranças da v2 emitem checkout.* / transparent.*
    else await notify(u, 'charge.paid');
    return u;
  }

  async function refresh(ch: Charge): Promise<Charge> {
    if (ch.status !== 'PENDING') return ch;
    if (ch.mode === 'live') {
      if (ch.kind === 'pix') {
        // roteador: undefined = cobrança não é dele (segue igual); null = ainda não dá para confirmar
        const routed = pixRouter ? await pixRouter.statusFor(ch).catch(() => null) : undefined;
        if (routed !== undefined) {
          if (routed?.paid) return markPaid(ch, routed.endToEndId, routed);
        } else {
          const st = await pixFor('live', ch.provider).getStatus(ch.txid).catch(() => null);
          if (st?.paid) return markPaid(ch, st.endToEndId);
        }
      } else if (ch.boleto) {
        const p = boletoFor('live', ch.provider);
        const st = await p.getStatus(ch.boleto.providerChargeId).catch(() => null);
        if (st?.paid) return markPaid(ch);
        // Inter: boleto emitido de forma assíncrona, a linha digitável pode ter chegado depois da criação
        if (!ch.boleto.barcode && p.getBoleto) {
          const r = await p.getBoleto(ch.boleto.providerChargeId).catch(() => null);
          if (r?.barcode) ch = await store.updateCharge(ch.id, { boleto: { ...ch.boleto, barcode: r.barcode, digitableLine: r.digitableLine }, ...(r.brCode && !ch.brCode ? { brCode: r.brCode } : {}) });
        }
      }
    }
    if (ch.expiresAt < new Date()) {
      const exp = await store.updateCharge(ch.id, { status: 'EXPIRED' });
      if (!exp.origin || exp.origin === 'v1') await notify(exp, 'charge.expired');
      return exp;
    }
    return ch;
  }

  const customerSchema = z.object({
    name: z.string().min(2).max(200).optional(),
    email: z.string().email().optional(),
    taxId: z.string().max(20).optional(),
    cellphone: z.string().max(20).optional(),
  });

  // ---------- Públicas ----------
  // Banner de cookies + pixel (só depois de "Aceitar") na landing e nos docs; checkout do pagador fica sem.
  const withPublicPixel = (html: string) => {
    if (!pixel.on) return html;
    const i = html.lastIndexOf('</body>');
    return i < 0 ? html : html.slice(0, i) + pixel.snippet({ identify: false }) + html.slice(i);
  };
  app.get('/', c => {
    if ((c.req.header('Accept') ?? '').includes('text/html')) return c.html(withPublicPixel(homePage(baseUrl(), { pix: brl(FEES.pix), boleto: brl(FEES.boleto) })));
    return c.json({ name: 'Dona Maria Pay', version: '1.5.0', docs: `${baseUrl()}/docs` });
  });
  app.get('/manifest.webmanifest', c => c.json(manifest(), 200, { 'Content-Type': 'application/manifest+json' }));
  for (const path of assetPaths) {
    app.get(path, c => {
      const a = readAsset(path)!;
      return c.body(a.body, 200, { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=86400' });
    });
  }
  app.get('/health', c => c.json({ ok: true }));
  app.get('/fees', c => c.json(ok(feeTable())));
  app.get('/docs', c => c.html(withPublicPixel(docsPage(baseUrl() || new URL(c.req.url).origin))));

  app.get('/pay/:id', async c => {
    const id = c.req.param('id');
    if (id.startsWith('bill_')) return v2.renderHosted(c, id); // checkout / link de pagamento da v2
    const ch = await store.getChargePublic(id);
    if (!ch) return c.text('Cobrança não encontrada', 404);
    const fresh = await refresh(ch);
    // InfinitePay não devolve QR: a página dela é o checkout (só enquanto pendente; pago/expirado mostra a nossa)
    // ela não deixa embutir a tela (frame-ancestors), então mostramos a nossa página com o botão para a dela
    let partnerUrl: string | null = null;
    if (pixRouter && fresh.provider === 'infinitepay' && fresh.status === 'PENDING') {
      const route = await pixRouter.getRoute(fresh.id);
      if (route?.paymentUrl) partnerUrl = route.paymentUrl;
    }
    const qr = fresh.brCode ? await QRCode.toDataURL(fresh.brCode, { margin: 1, width: 400 }) : null;
    const ck = fresh.checkoutId ? await store.checkouts.get(fresh.checkoutId) : null;
    return c.html(checkoutPage(fresh, qr, baseUrl(), { completionUrl: ck?.completionUrl, brand: payBrandOf(await store.getMerchant(fresh.merchantId)), partnerUrl }));
  });
  v2.mountHosted(app);
  app.get('/pay/:id/status', async c => {
    const ch = await store.getChargePublic(c.req.param('id'));
    if (!ch) return c.json(fail('Cobrança não encontrada'), 404);
    return c.json(ok({ status: (await refresh(ch)).status }));
  });

  // PDF do boleto quando o PSP só entrega pela API (Inter): busca na hora, não guarda
  app.get('/pay/:id/boleto.pdf', async c => {
    const ch = await store.getChargePublic(c.req.param('id'));
    if (!ch || ch.kind !== 'boleto' || !ch.boleto || ch.mode !== 'live') return c.text('Boleto não encontrado', 404);
    const p = boletoFor('live', ch.provider);
    if (!p.getPdf) return c.redirect(`/pay/${ch.id}`);
    const pdf = await p.getPdf(ch.boleto.providerChargeId);
    return c.body(new Uint8Array(pdf), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boleto-${ch.id}.pdf"`, 'Cache-Control': 'private, max-age=300' });
  });

  app.route('/admin', adminRoutes(store, config.adminToken));

  // ---------- Autenticação por API key, permissões e limite de requisições ----------
  const limiter = rateLimiter(opts.rateLimitPerSecond ?? config.rateLimitPerSecond);
  const authenticate = (version: 1 | 2) => async (c: C, next: () => Promise<void>) => {
    const err = (msg: string, status: 401 | 429) => c.json(version === 2 ? { data: null, success: false, error: msg } : fail(msg), status);
    // chamada interna do app do lojista (/app/api): já autenticada pela sessão. O env só é preenchido por app.request
    // dentro do processo; requisições de fora chegam com o env do servidor Node, sem esse símbolo.
    const session = (c.env as Record<symbol, AppCaller> | undefined)?.[APP_SESSION];
    if (session) {
      const rl = limiter(session.merchantId);
      for (const [k, v] of Object.entries(rl.headers)) c.header(k, v);
      if (!rl.allowed) return err('Too many requests', 429);
      c.set('merchantId', session.merchantId);
      c.set('mode', session.mode);
      c.set('permissions', null);
      return next();
    }
    const header = c.req.header('Authorization') ?? '';
    if (version === 2 && !/^Bearer\s+\S+/i.test(header)) return err('Unauthorized', 401);
    const key = header.replace(/^Bearer\s+/i, '');
    const rec = modeOfKey(key) ? await store.findApiKey(hashKey(key)) : null;
    if (!rec) return err(version === 2 ? 'Invalid or inactive API key' : 'API key inválida', 401);
    const rl = limiter(rec.merchantId);
    for (const [k, v] of Object.entries(rl.headers)) c.header(k, v);
    if (!rl.allowed) return err('Too many requests', 429);
    if (version === 1 && !hasPermission(rec.permissions, 'V1:ALL')) return err('Esta chave não tem acesso às rotas /v1 (permissão V1:ALL)', 401);
    c.set('merchantId', rec.merchantId);
    c.set('mode', rec.mode);
    c.set('permissions', rec.permissions ?? null);
    await next();
  };
  app.use('/v1/*', authenticate(1));
  app.use('/v2/*', authenticate(2));
  v2.mount(app);
  const routerRoutes = routerDeps ? mountPixRouterRoutes(app, routerDeps) : null;

  // ---------- MCP e rotas para agentes de IA ----------
  // ---------- App do lojista (/app) ----------
  mountWebApp(app, { store, oauthProviders: opts.oauthProviders, oauthFetch: opts.oauthFetch, pixel, pixRouter, plan });

  mountMcp(app, { store, limiter, liveSimulation, baseUrl: c => baseUrl() || new URL(c.req.url).origin });

  app.get('/v1/fees', c => c.json(ok(feeTable())));

  // ---------- Chaves Pix ----------
  app.post('/v1/pix/keys', async c => {
    const b = await body(c, z.object({ key: z.string().max(77).optional() }));
    const mode = c.get('mode');
    let key: string, type: string;
    if (b.key) {
      const t = pixKeyType(b.key);
      if (!t) throw new HttpError(400, 'Chave Pix inválida (CPF, CNPJ, e-mail, +55 telefone ou aleatória)');
      key = b.key.trim(); type = t;
    } else {
      const p = pixFor(mode);
      if (!p.createRandomKey) throw new HttpError(501, 'Gerar chave aleatória exige PIX_PROVIDER=efi. Ou envie { "key": "sua-chave" } para cadastrar uma existente.');
      key = await p.createRandomKey(); type = 'evp';
      if (mode === 'live' && p.name === 'efi' && config.publicUrl && config.pspWebhookToken) {
        await registerEfiWebhook(`${baseUrl()}/psp/efi/${config.pspWebhookToken}`, key).catch(e => console.error('[efi webhook]', e.message));
      }
    }
    const rec = { id: newId('pixkey'), merchantId: c.get('merchantId'), mode, key, type, createdAt: new Date() };
    await store.createPixKey(rec);
    return c.json(ok({ id: rec.id, key, type, default: true, devMode: mode === 'test', createdAt: rec.createdAt.toISOString() }), 201);
  });

  app.get('/v1/pix/keys', async c => {
    const keys = await store.listPixKeys(c.get('merchantId'), c.get('mode'));
    return c.json(ok(keys.map((k, i) => ({ id: k.id, key: k.key, type: k.type, default: i === 0, createdAt: k.createdAt.toISOString() }))));
  });

  // ---------- Pix com valor fixo (QR estático, reutilizável) ----------
  app.post('/v1/pix/static', async c => {
    const b = await body(c, z.object({ amount: z.number().int().min(1).max(100_000_000).optional(), description: z.string().max(40).optional() }));
    const own = await merchantPix(c.get('merchantId'), c.get('mode'));
    const key = own.key ?? (c.get('mode') === 'test' ? config.pixKey || 'teste@mariapay.dev' : config.pixKey);
    if (!key) throw new HttpError(400, 'Cadastre uma chave em POST /v1/pix/keys');
    const brCode = buildStaticBrCode({ pixKey: key, merchantName: own.name || config.merchantName, merchantCity: config.merchantCity, amountCents: b.amount, description: b.description });
    return c.json(ok({
      amount: b.amount ?? null, amountFormatted: b.amount ? brl(b.amount) : 'valor livre', pixKey: key, brCode,
      brCodeBase64: await QRCode.toDataURL(brCode, { margin: 1, width: 400 }),
      note: 'QR estático: reutilizável e sem confirmação automática. Para rastrear pagamento use POST /v1/pix/charges.',
    }), 201);
  });

  // ---------- Cobranças Pix ----------
  app.post('/v1/pix/charges', async c => {
    const b = await body(c, z.object({
      amount: z.number().int().min(100, 'mínimo R$ 1,00').max(100_000_000),
      expiresIn: z.number().int().min(60).max(60 * 60 * 24 * 30).default(3600),
      description: z.string().max(140).optional(),
      customer: customerSchema.optional(),
      metadata: z.record(z.unknown()).optional(),
    }));
    const mode = c.get('mode');
    if (routerDeps && mode === 'live' && pixRouter!.allowed(c.get('merchantId'))) {
      const raw = (await c.req.json().catch(() => ({}))) as { routing?: unknown };
      const rp = raw.routing === undefined ? null : routingSchema.safeParse(raw.routing);
      if (rp && !rp.success) throw new HttpError(400, `routing: ${rp.error.issues.map(i => `${i.path.join('.') || 'routing'}: ${i.message}`).join('; ')}`);
      const routing = rp?.data;
      const r = await createRoutedPix(routerDeps, {
        merchantId: c.get('merchantId'), mode, amount: b.amount, description: b.description, expiresIn: b.expiresIn, customer: b.customer ?? null,
        needs: needsOf(routing), split: routing?.split?.map(s => ({ pixKey: s.pixKey, amountCents: s.amount, type: s.type })),
        allowHostedFallback: routing?.allowHostedFallback, charge: { metadata: b.metadata ?? null },
      });
      if (r) {
        const v = await view(r.ch);
        return c.json(ok({ ...v, paymentUrl: r.routed.paymentUrl ?? v.paymentUrl, routing: { provider: r.routed.provider, reason: r.routed.reason, failover: r.routed.attempts.length > 1 } }), 201);
      }
    }
    const provider = pixFor(mode);
    const ourTxid = rand(provider.txidLength);
    const created = await provider.createCharge({
      txid: ourTxid, amountCents: b.amount, description: b.description, expiresIn: b.expiresIn,
      payer: { name: b.customer?.name, taxId: b.customer?.taxId, email: b.customer?.email },
      ...(await merchantPix(c.get('merchantId'), mode).then(p => ({ pixKey: p.key, merchantName: p.name }))),
    });
    const { brCode } = created;
    const txid = created.txid ?? ourTxid;
    const now = new Date();
    const ch: Charge = {
      id: newId('pix_char'), merchantId: c.get('merchantId'), mode, kind: 'pix', provider: provider.name, txid,
      amount: b.amount, fee: feeFor('pix', await feeTierOf(store, c.get('merchantId')), b.amount), description: b.description ?? null, status: 'PENDING', brCode, boleto: null,
      customer: b.customer ?? null, metadata: b.metadata ?? null, endToEndId: null,
      expiresAt: new Date(now.getTime() + b.expiresIn * 1000), paidAt: null, createdAt: now,
    };
    await store.createCharge(ch);
    return c.json(ok(await view(ch)), 201);
  });

  // ---------- Boletos ----------
  const addressSchema = z.object({
    zipCode: z.string().max(12), street: z.string().min(1).max(200), number: z.string().max(20).optional(),
    neighborhood: z.string().max(120).optional(), city: z.string().min(1).max(120), state: z.string().length(2), complement: z.string().max(120).optional(),
  });
  const boletoBase = {
    description: z.string().min(1).max(255),
    customer: customerSchema.extend({
      name: z.string().min(2).max(200),
      taxId: z.string().refine(isTaxId, 'CPF ou CNPJ inválido'),
      address: addressSchema.optional(), // obrigatório com o Inter
    }),
    finePercent: z.number().min(0).max(2).optional(),          // limite legal de multa: 2%
    interestMonthly: z.number().min(0).max(10).optional(),
    metadata: z.record(z.unknown()).optional(),
  };
  const dueDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').refine(d => d >= todaySP(), 'vencimento no passado');

  async function saveBoleto(c: C, r: BoletoResult, b: any, providerName: string | BoletoProvider, extra: { installment?: number; installments?: number; carnetId?: string; id?: string }) {
    const mode = c.get('mode');
    const id = extra.id ?? newId('bol');
    const provider = typeof providerName === 'string' ? null : providerName;
    if (provider) providerName = provider.name;
    let brCode = r.brCode ?? '';
    if (!brCode && mode === 'test') {
      const own = await merchantPix(c.get('merchantId'), mode);
      brCode = buildStaticBrCode({ pixKey: own.key ?? (config.pixKey || 'teste@mariapay.dev'), merchantName: own.name || config.merchantName, merchantCity: config.merchantCity, amountCents: r.amount, txid: id.replace(/[^A-Za-z0-9]/g, '').slice(-25) });
    }
    const expires = new Date(`${r.dueDate}T23:59:59-03:00`);
    expires.setDate(expires.getDate() + config.boletoGraceDays);
    const ch: Charge = {
      id, merchantId: c.get('merchantId'), mode, kind: 'boleto', provider: providerName as string, txid: `b${rand(24)}`,
      amount: r.amount, fee: feeFor('boleto', await feeTierOf(store, c.get('merchantId')), r.amount), description: b.description, status: 'PENDING', brCode,
      boleto: {
        providerChargeId: r.providerChargeId, barcode: r.barcode, digitableLine: r.digitableLine, dueDate: r.dueDate,
        pdfUrl: r.pdfUrl ?? (provider?.getPdf ? `${baseUrl()}/pay/${id}/boleto.pdf` : `${baseUrl()}/pay/${id}`), installment: extra.installment ?? null, installments: extra.installments ?? null, carnetId: extra.carnetId ?? null,
      },
      customer: b.customer, metadata: b.metadata ?? null, endToEndId: null, expiresAt: expires, paidAt: null, createdAt: new Date(),
    };
    await store.createCharge(ch);
    return ch;
  }

  app.post('/v1/boletos', async c => {
    const b = await body(c, z.object({ ...boletoBase, amount: z.number().int().min(BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE).max(100_000_000), dueDate: dueDateSchema }));
    const provider = boletoFor(c.get('mode'));
    const id = newId('bol');
    const r = await provider.createBoleto({ customId: id, amountCents: b.amount, dueDate: b.dueDate, description: b.description, customer: b.customer as any, finePercent: b.finePercent, interestMonthly: b.interestMonthly });
    return c.json(ok(await view(await saveBoleto(c, r, b, provider, { id }))), 201);
  });

  // Boleto parcelado (carnê)
  app.post('/v1/boletos/carne', async c => {
    const b = await body(c, z.object({
      ...boletoBase,
      totalAmount: z.number().int().max(1_000_000_000),
      installments: z.number().int().min(2).max(24),
      firstDueDate: dueDateSchema,
    }).refine(v => minInstallment(v.totalAmount, v.installments) >= BOLETO_MIN_CENTS, `${BOLETO_MIN_MESSAGE}: cada parcela do carnê precisa ser de no mínimo R$ 10,00`));
    const provider = boletoFor(c.get('mode'));
    const carnetCustomId = newId('car');
    const r = await provider.createCarnet({ customId: carnetCustomId, totalCents: b.totalAmount, installments: b.installments, firstDueDate: b.firstDueDate, description: b.description, customer: b.customer as any, finePercent: b.finePercent, interestMonthly: b.interestMonthly });
    const parcels: Charge[] = [];
    for (const [i, p] of r.parcels.entries()) {
      parcels.push(await saveBoleto(c, p, { ...b, description: `${b.description} (${i + 1}/${r.parcels.length})` }, provider, { installment: i + 1, installments: r.parcels.length, carnetId: r.carnetId }));
    }
    return c.json(ok({
      carnetId: r.carnetId,
      totalAmount: b.totalAmount,
      installments: parcels.length,
      pdfUrl: r.pdfUrl,
      parcels: await Promise.all(parcels.map(view)),
    }), 201);
  });

  app.get('/v1/boletos/carne/:carnetId', async c => {
    const list = await store.listCharges(c.get('merchantId'), c.get('mode'), { kind: 'boleto', carnetId: c.req.param('carnetId'), limit: 100 });
    if (!list.length) throw new HttpError(404, 'Carnê não encontrado');
    const fresh = await Promise.all(list.map(refresh));
    fresh.sort((a, b) => (a.boleto!.installment ?? 0) - (b.boleto!.installment ?? 0));
    return c.json(ok({
      carnetId: c.req.param('carnetId'),
      totalAmount: fresh.reduce((s, x) => s + x.amount, 0),
      paidInstallments: fresh.filter(x => x.status === 'PAID').length,
      installments: fresh.length,
      parcels: await Promise.all(fresh.map(view)),
    }));
  });

  // ---------- Rotas comuns (Pix e boleto) ----------
  const mountCommon = (prefix: string, kind: ChargeKind) => {
    app.get(prefix, async c => {
      const limit = Math.min(Number(c.req.query('limit') ?? 20) || 20, 100);
      return c.json(ok(await Promise.all((await store.listCharges(c.get('merchantId'), c.get('mode'), { kind, limit })).map(view))));
    });
    const load = async (c: C) => {
      const ch = await store.getCharge(c.req.param('id')!, c.get('merchantId'));
      if (!ch || ch.kind !== kind) throw new HttpError(404, 'Cobrança não encontrada');
      return ch;
    };
    app.get(`${prefix}/:id`, async c => c.json(ok(await view(await refresh(await load(c))))));
    app.post(`${prefix}/:id/simulate-payment`, async c => {
      if (c.get('mode') !== 'test' && !liveSimulation()) throw new HttpError(403, 'Disponível apenas com chave sp_test_');
      const ch = await load(c);
      if (ch.status !== 'PENDING') throw new HttpError(409, `Cobrança está ${ch.status}`);
      if (ch.mode === 'live') return c.json(ok(await view(await simulateLive(ch)))); // stage da Cora
      return c.json(ok(await view(await markPaid(ch, kind === 'pix' ? `E${rand(31)}` : undefined))));
    });
    app.post(`${prefix}/:id/cancel`, async c => {
      const ch = await load(c);
      if (ch.status !== 'PENDING') throw new HttpError(409, `Cobrança está ${ch.status}`);
      if (ch.mode === 'live' && ch.kind === 'boleto' && ch.boleto) await boletoFor('live', ch.provider).cancel?.(ch.boleto.providerChargeId);
      if (ch.mode === 'live' && ch.kind === 'pix') {
        const viaRouter = pixRouter ? await pixRouter.cancel(ch) : false;
        if (!viaRouter) await pixFor('live', ch.provider).cancel?.(ch.txid);
      }
      const u = await store.updateCharge(ch.id, { status: 'CANCELLED' });
      await notify(u, 'charge.cancelled');
      return c.json(ok(await view(u)));
    });
  };
  mountCommon('/v1/pix/charges', 'pix');
  mountCommon('/v1/boletos', 'boleto');

  // ---------- Lojista ----------
  app.put('/v1/merchant/webhook', async c => {
    const b = await body(c, z.object({ url: z.string().url().nullable() }));
    const url = b.url ? await validateWebhookUrl(b.url, { allowInsecure: allowInsecureWebhooks }) : null;
    const m = await store.getMerchant(c.get('merchantId'));
    const secret = m?.webhookSecret ?? generateWebhookSecret();
    await store.updateMerchantWebhook(c.get('merchantId'), url, secret);
    return c.json(ok({ url, secret }));
  });

  // Marca branca: páginas /pay/* só com o nome e o logo do lojista (sem a marca da plataforma)
  app.get('/v1/merchant/brand', async c => {
    const m = await store.getMerchant(c.get('merchantId'));
    return c.json(ok(m?.brand ?? { whiteLabel: false, name: null, logoUrl: null }));
  });
  app.put('/v1/merchant/brand', async c => {
    const b = await body(c, z.object({ whiteLabel: z.boolean(), name: z.string().max(80).nullable().optional(), logoUrl: z.string().max(500).nullable().optional() }));
    let brand;
    try { brand = parseBrand(b); } catch (e) { throw new HttpError(400, (e as Error).message); }
    await store.updateMerchantBrand(c.get('merchantId'), brand);
    return c.json(ok(brand));
  });

  app.get('/v1/merchant/balance', async c => {
    const s = await store.summary(c.get('merchantId'), c.get('mode'));
    return c.json(ok({ ...s, grossFormatted: brl(s.gross), feesFormatted: brl(s.fees), refundedFormatted: brl(s.refunded), netFormatted: brl(s.net) }));
  });

  // ---------- Webhooks de entrada dos PSPs ----------
  /** processamentos de webhook de PSP em andamento (os testes esperam por eles) */
  const pendingPsp = new Set<Promise<unknown>>();
  const checkToken = (c: Context) => {
    if (!config.pspWebhookToken || c.req.param('token') !== config.pspWebhookToken) throw new HttpError(403, 'forbidden');
  };

  app.post('/psp/efi/:token/pix', async c => {
    checkToken(c);
    const b = (await c.req.json().catch(() => ({}))) as { pix?: { txid?: string; endToEndId?: string }[] };
    for (const p of b.pix ?? []) {
      if (!p.txid) continue;
      const ch = await store.getChargeByTxid(p.txid);
      if (!ch || ch.status !== 'PENDING') continue;
      const st = await pixFor('live', ch.provider).getStatus(ch.txid); // confirma no PSP
      if (st?.paid) await markPaid(ch, st.endToEndId ?? p.endToEndId);
    }
    return c.json({ ok: true });
  });
  app.post('/psp/efi/:token', c => { checkToken(c); return c.json({ ok: true }); });

  // Cora: POST sem corpo; o que importa vem nos headers (webhook-event-type, webhook-resource-id).
  // Responde 200 na hora (a Cora espera no máximo 2 s) e confirma a fatura pela API antes de marcar como paga.
  const coraSeen = new Set<string>();
  async function onCoraEvent(eventId: string, type: string, resourceId: string) {
    if (!/^invoice\.paid$/i.test(type) || !resourceId) return;
    const ch = (await store.getChargeByTxid(resourceId)) ?? (await store.getChargeByProviderId(resourceId));
    if (!ch || ch.provider !== 'cora' || ch.mode !== 'live') return;
    // EXPIRED também: o QR da Cora continua pagável depois do vencimento, e o dinheiro já entrou
    if (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') return;
    const st = ch.kind === 'pix' ? await pixFor('live', ch.provider).getStatus(ch.txid) : await boletoFor('live', ch.provider).getStatus(ch.boleto!.providerChargeId);
    if (st?.paid) await markPaid(ch);
    if (eventId) { if (coraSeen.size > 10_000) coraSeen.clear(); coraSeen.add(eventId); }
  }
  app.post('/psp/cora/:token', async c => {
    checkToken(c);
    const eventId = c.req.header('webhook-event-id') ?? '';
    if (eventId && coraSeen.has(eventId)) return c.json({ ok: true });
    const job = onCoraEvent(eventId, c.req.header('webhook-event-type') ?? '', c.req.header('webhook-resource-id') ?? '')
      .catch(e => console.error('[cora webhook]', (e as Error).message));
    pendingPsp.add(job); job.finally(() => pendingPsp.delete(job));
    return c.json({ ok: true });
  });

  // Inter: Pix chega como { pix: [{ txid, endToEndId, ... }] } e Cobrança como [{ codigoSolicitacao, situacao, ... }].
  // Sem assinatura: token na URL e consulta da cobrança no Inter antes da baixa. Responde 200 na hora e processa em seguida.
  async function onInterPix(item: { txid?: string; endToEndId?: string }) {
    if (!item.txid) return;
    const ch = await store.getChargeByTxid(item.txid);
    if (!ch || ch.provider !== 'inter' || ch.mode !== 'live' || ch.kind !== 'pix') return;
    if (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') return; // pago depois de expirar: o dinheiro entrou
    const st = await pixFor('live', 'inter').getStatus(ch.txid);
    if (st?.paid) await markPaid(ch, st.endToEndId ?? item.endToEndId);
  }
  async function onInterCobranca(item: { codigoSolicitacao?: string; situacao?: string }) {
    if (!item.codigoSolicitacao || !['RECEBIDO', 'MARCADO_RECEBIDO'].includes(String(item.situacao))) return;
    const ch = await store.getChargeByProviderId(item.codigoSolicitacao);
    if (!ch || ch.provider !== 'inter' || ch.mode !== 'live' || !ch.boleto) return;
    if (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') return;
    const st = await boletoFor('live', 'inter').getStatus(ch.boleto.providerChargeId);
    if (st?.paid) await markPaid(ch);
  }
  const interHook = async (c: Context) => {
    checkToken(c);
    const b: any = await c.req.json().catch(() => null);
    const jobs: Promise<unknown>[] = [];
    if (Array.isArray(b)) for (const it of b) jobs.push(onInterCobranca(it ?? {}));
    else if (Array.isArray(b?.pix)) for (const it of b.pix) jobs.push(onInterPix(it ?? {}));
    const job = Promise.all(jobs.map(j => j.catch(e => console.error('[inter webhook]', (e as Error).message))));
    pendingPsp.add(job); job.finally(() => pendingPsp.delete(job));
    return c.json({ ok: true });
  };
  app.post('/psp/inter/:token', interHook);
  app.post('/psp/inter/:token/:kind', interHook); // /pix e /cobranca

  // Woovi: { event: 'OPENPIX:CHARGE_COMPLETED', charge: { correlationID, status, ... }, pix?: { endToEndId }, boleto? }.
  // Assinado em x-webhook-signature (RSA-SHA256 do corpo cru, chave pública da Woovi): sem assinatura válida, 401 e nada muda.
  // Mesmo assinado, a cobrança é consultada na Woovi antes da baixa. Responde 200 na hora e processa em seguida.
  const wooviSeen = new Set<string>();
  async function onWooviPaid(b: any) {
    const corr = String(b?.charge?.correlationID ?? '');
    if (!corr) return;
    const ch = (await store.getChargeByTxid(corr)) ?? (await store.getChargeByProviderId(corr));
    if (!ch || ch.provider !== 'woovi' || ch.mode !== 'live') return;
    if (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') return; // pago depois de expirar: o dinheiro entrou
    if (ch.kind === 'pix') {
      // cobrança do roteador (conta Woovi da loja ou subconta): confere com as credenciais dela
      const routed = pixRouter ? await pixRouter.statusFor(ch) : undefined;
      if (routed !== undefined) { if (routed?.paid) await markPaid(ch, routed.endToEndId ?? b?.pix?.endToEndId ?? undefined); return; }
      const st = await pixFor('live', 'woovi').getStatus(ch.txid);
      if (st?.paid) await markPaid(ch, st.endToEndId ?? b?.pix?.endToEndId ?? undefined);
    } else if (ch.boleto) {
      const st = await boletoFor('live', 'woovi').getStatus(ch.boleto.providerChargeId);
      if (st?.paid) await markPaid(ch);
    }
  }
  app.post('/psp/woovi/:token', async c => {
    checkToken(c);
    const raw = await c.req.text();
    let b: any = null;
    try { b = JSON.parse(raw); } catch { /* corpo inválido */ }
    if (b?.evento === 'teste_webhook') return c.json({ ok: true }); // chamada de teste da Woovi ao cadastrar
    if (!(await verifyWooviWebhook(raw, c.req.header('x-webhook-signature') ?? '', getWoovi()))) return c.json({ ok: false, error: 'assinatura inválida' }, 401);
    const event = String(b?.event ?? '');
    const key = `${event}:${b?.charge?.correlationID ?? ''}:${b?.charge?.status ?? ''}`;
    if (/CHARGE_COMPLETED/.test(event) && !wooviSeen.has(key)) {
      const job = onWooviPaid(b)
        .then(() => { if (wooviSeen.size > 10_000) wooviSeen.clear(); wooviSeen.add(key); })
        .catch(e => console.error('[woovi webhook]', (e as Error).message));
      pendingPsp.add(job); job.finally(() => pendingPsp.delete(job));
    }
    return c.json({ ok: true });
  });

  app.post('/psp/efi-boleto/:token', async c => {
    checkToken(c);
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const notification = String(form.notification ?? '');
    if (!notification) return c.json({ ok: true });
    for (const ev of await efiResolveNotification(notification)) {
      if (!ev.paid) continue;
      const ch = await store.getChargeByProviderId(ev.chargeId);
      if (ch && ch.status === 'PENDING') await markPaid(ch);
    }
    return c.json({ ok: true });
  });

  // ---------- Conferência leve dos Pix reais da InfinitePay (sem fila: a cada 5 min, só lojas liberadas no roteador) ----------
  // Só confere quem já tem slug + transaction_nsu (vieram no webhook ou na volta do comprador) e tem menos de 24 h:
  // cobre o webhook cuja confirmação falhou. Sem esses dados o payment_check nem é chamado. Nunca marca como expirada.
  let polling = false;
  async function pollRoutedPix(now = Date.now()): Promise<number> {
    if (!pixRouter || polling) return 0;
    polling = true;
    let paid = 0;
    try {
      const ids = opts.pixRouter !== undefined ? (opts.pollMerchantIds ?? []) : config.pixRouter.merchantIds.filter(id => id !== '*');
      for (const mid of ids) {
        const list = await store.listCharges(mid, 'live', { kind: 'pix', limit: 50 });
        for (const ch of list) {
          if (ch.provider !== 'infinitepay' || (ch.status !== 'PENDING' && ch.status !== 'EXPIRED') || now - ch.createdAt.getTime() > 24 * 3600_000) continue;
          const route = await pixRouter.getRoute(ch.id).catch(() => null);
          const pd = (route?.providerData ?? {}) as Record<string, unknown>;
          if (!pd.transaction_nsu || !(pd.invoice_slug || pd.slug)) continue;
          const st = await pixRouter.statusFor(ch).catch(e => { console.error('[pix-router poll]', (e as Error).message); return null; });
          if (st?.paid) { await markPaid(ch, st.endToEndId, st); paid++; }
        }
      }
    } finally { polling = false; }
    return paid;
  }
  if (pixRouter && opts.pixRouter === undefined && process.env.PIX_ROUTER_POLL !== 'false') {
    setInterval(() => { pollRoutedPix().catch(e => console.error('[pix-router poll]', (e as Error).message)); }, 5 * 60_000).unref();
  }

  return Object.assign(app, { pollRoutedPix, settlePsp: () => Promise.all([...pendingPsp, ...(routerRoutes ? [routerRoutes.settle()] : [])]) });
}
