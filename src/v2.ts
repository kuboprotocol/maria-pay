// API v2: produtos, clientes, cupons, checkout hospedado, links de pagamento,
// checkout transparente (Pix e boleto) e reembolso. Rotas, corpos e respostas seguem
// o formato { data, success, error }, com valores em centavos.
import type { Context, Hono } from 'hono';
import QRCode from 'qrcode';
import { z } from 'zod';
import { addMonths, BOLETO_MIN_CENTS, BOLETO_MIN_MESSAGE } from './boleto.js';
import { buildStaticBrCode } from './brcode.js';
import { config, refundReturnsFee } from './config.js';
import { HttpError } from './errors.js';
import { feeFor, feeTierOf } from './fees.js';
import { newId, rand, type Mode } from './ids.js';
import { hasPermission, rateLimiter, type Permission } from './permissions.js';
import type { BoletoAddress, BoletoProvider, PixProvider } from './providers/types.js';
import { hostedCheckoutPage, type HostedState } from './hosted.js';
import { payBrandOf } from './white-label.js';
import type { Charge, Checkout, Coupon, CustomerRecord, Page, Paged, Product, Store, Utm, WebhookRecord } from './store.js';
import { isTaxId, todaySP } from './validate.js';
import { deliver, validateWebhookUrl, WEBHOOK_EVENTS, WEBHOOK_SECRET_MIN } from './webhooks.js';

type Vars = { merchantId: string; mode: Mode; permissions: string[] | null };
type C = Context<{ Variables: Vars }>;

export interface V2Deps {
  store: Store;
  pixFor(mode: Mode, name?: string): PixProvider;
  boletoFor(mode: Mode, name?: string): BoletoProvider;
  /** chave live pode simular pagamento (PSP em ambiente de testes, como o stage da Cora) */
  liveSimulation?(): boolean;
  simulateLive?(ch: Charge): Promise<Charge>;
  merchantKey(merchantId: string, mode: Mode): Promise<string | undefined>;
  baseUrl(): string;
  refresh(ch: Charge): Promise<Charge>;
  markPaid(ch: Charge, endToEndId?: string): Promise<Charge>;
  /** aceita webhook http:// e localhost (testes / modo memória) */
  allowInsecureWebhooks?: boolean;
  /**
   * Roteador Pix (só com PIX_ROUTER_ENABLED=true). Devolve a cobrança já criada e gravada, ou null para seguir o
   * caminho antigo (loja fora do roteador). Ausente = comportamento antigo.
   */
  routePix?(o: {
    merchantId: string; mode: Mode; amount: number; description?: string; expiresIn: number; origin: Charge['origin'];
    customer?: { name?: string; email?: string; taxId?: string; cellphone?: string } | null;
    split?: { subAccountId: string; amount: number }[];
    charge: Partial<Charge>;
  }): Promise<Charge | null>;
  /** a loja pode usar split pelo roteador (conta Woovi)? Ausente = split recusado, como antes */
  routerSplitsFor?(merchantId: string, mode: Mode): Promise<boolean>;
}

const bad = (msg: string) => new HttpError(400, msg);
const digits = (s: string) => s.replace(/\D/g, '');
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Erro de cupom: mensagem da API + mensagem para o cliente na página de pagamento */
class CouponError extends HttpError {
  constructor(msg: string, public pt: string) { super(400, msg); }
}

function addBusinessDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00-03:00`);
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n--; }
  return d.toISOString().slice(0, 10);
}

export function maskTaxId(t: string | null | undefined) {
  if (!t) return null;
  const d = digits(t);
  if (d.length === 11) return `${d.slice(0, 3)}.***.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `${d.slice(0, 2)}.***.${d.slice(5, 8)}/${d.slice(8, 12)}-**`;
  return '***';
}

// ---------- Schemas ----------
const interestSchema = z.object({ value: z.number().int().min(0) });
const fineSchema = z.object({ value: z.number().int().min(0), type: z.enum(['PERCENTAGE', 'FIXED']) });
const utmSchema = z.object({
  source: z.string().max(200).nullish(), medium: z.string().max(200).nullish(), campaign: z.string().max(200).nullish(),
  term: z.string().max(200).nullish(), content: z.string().max(200).nullish(), src: z.string().max(200).nullish(), sck: z.string().max(200).nullish(),
});
const addressSchema = z.object({
  zipCode: z.string(), street: z.string().min(1).max(200), number: z.string().min(1).max(20), neighborhood: z.string().min(1).max(120),
  city: z.string().min(1).max(120), state: z.string(), complement: z.string().max(120).optional(),
});
const productSchema = z.object({
  externalId: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  price: z.number().int(),
  currency: z.string().default('BRL'),
  description: z.string().max(2000).optional(),
  imageUrl: z.string().url().nullish(),
  image: z.string().url().optional(),
  fileUrl: z.string().url().optional(),
  cycle: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMIANNUALLY', 'ANNUALLY']).nullish(),
  trialDays: z.number().int().optional(),
});
const customerSchema = z.object({
  email: z.string().email('email must be a valid email'),
  name: z.string().min(1).max(200).optional(),
  cellphone: z.string().max(30).optional(),
  taxId: z.string().max(30).optional(),
  zipCode: z.string().max(12).optional(),
  address: addressSchema.optional(),
  metadata: z.record(z.string()).optional(),
});
const couponSchema = z.object({
  code: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/, 'use letras, números, _ ou -'),
  notes: z.string().max(500).optional(),
  maxRedeems: z.number().int(),
  discountKind: z.enum(['PERCENTAGE', 'FIXED']),
  discount: z.number().int(),
  startsAt: z.string().optional(),
  expiresAt: z.string().optional(),
});
const PAY_METHODS = ['PIX', 'CARD', 'BOLETO', 'APPLE_PAY', 'GOOGLE_PAY'] as const;
const checkoutSchema = z.object({
  items: z.array(z.object({ id: z.string().min(1), quantity: z.number().int().min(1).max(100_000).default(1) })).min(1).max(100),
  methods: z.array(z.enum(PAY_METHODS)).optional(),
  returnUrl: z.string().url().optional(),
  completionUrl: z.string().url().optional(),
  customerId: z.string().optional(),
  coupons: z.array(z.string().min(1).max(100)).max(50).optional(),
  externalId: z.string().min(1).max(200).optional(),
  upSellProductId: z.string().optional(),
  dueDate: z.string().optional(),
  interest: interestSchema.optional(),
  fine: fineSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
  card: z.object({ maxInstallments: z.number().int().min(1).max(12), passFeesToCustomer: z.boolean().optional() }).optional(),
  frequency: z.string().optional(),
});
const transparentSchema = z.object({
  method: z.enum(['PIX', 'BOLETO', 'CARD']).default('PIX'),
  data: z.object({
    amount: z.number().int(),
    expiresIn: z.number().int().optional(),
    dueDate: z.string().optional(),
    description: z.string().max(500).optional(),
    customer: z.object({
      name: z.string().min(1).max(200), taxId: z.string().max(30),
      email: z.string().email().optional(), cellphone: z.string().max(30).optional(),
      address: addressSchema.optional(), // boleto pelo Inter exige endereço
    }).optional(),
    ensureSameTaxId: z.boolean().optional(),
    externalId: z.string().min(1).max(200).optional(),
    interest: interestSchema.optional(),
    fine: fineSchema.optional(),
    token: z.string().optional(),
    cardToken: z.string().max(200).optional(),
    installmentCount: z.number().int().min(1).max(12).optional(),
    coupon: z.string().max(100).optional(),
    passFeesToCustomer: z.boolean().optional(),
    metadata: z.record(z.unknown()).optional(),
    splits: z.array(z.object({ subAccountId: z.string(), amount: z.number().int().min(1) })).optional(),
    utm: utmSchema.optional(),
  }),
});
const refundSchema = z.object({ id: z.string().min(1), reason: z.string().max(500).optional() });
const webhookSchema = z.object({
  name: z.string().min(1).max(200),
  endpoint: z.string().min(1).max(2048),
  /** escolhido pelo lojista (32+ caracteres); sem ele, a Dona Maria Pay gera um e devolve só na criação */
  secret: z.string().max(512).optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
});
const startSchema = z.object({
  method: z.enum(['PIX', 'BOLETO']),
  coupon: z.string().max(100).optional(),
  customer: z.object({
    name: z.string().max(200).optional(), email: z.string().max(200).optional(),
    taxId: z.string().max(30).optional(), cellphone: z.string().max(30).optional(),
  }).optional(),
  skipCustomer: z.boolean().optional(),
  utm: utmSchema.optional(),
});

function schemaError(e: z.ZodError) {
  return new HttpError(422, e.issues.map(i => {
    const path = i.path.join('.');
    return i.code === 'invalid_type' && i.received === 'undefined' ? `Property '${path}' is missing` : `${path || 'body'}: ${i.message}`;
  }).join('; '));
}
function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw schemaError(r.error);
  return r.data;
}

export function createV2(d: V2Deps) {
  const { store } = d;
  const payUrl = (id: string) => `${d.baseUrl()}/pay/${id}`;

  // ---------- Visões (formato das respostas) ----------
  const productView = (p: Product) => ({
    id: p.id, externalId: p.externalId, name: p.name, description: p.description ?? '', imageUrl: p.imageUrl,
    price: p.price, currency: p.currency, cycle: p.cycle, trialDays: p.trialDays, hasFile: !!p.fileUrl,
    status: p.status, devMode: p.mode === 'test', createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt),
  });
  const customerView = (c: CustomerRecord) => ({
    id: c.id, devMode: c.mode === 'test', name: c.name, cellphone: c.cellphone, email: c.email, taxId: c.taxId,
    country: 'BR', zipCode: c.zipCode, address: c.address, metadata: c.metadata ?? {},
    createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
  });
  const couponStatus = (c: Coupon) => (c.status === 'ACTIVE' && c.expiresAt && c.expiresAt < new Date() ? 'EXPIRED' : c.status);
  const couponView = (c: Coupon) => ({
    id: c.code, notes: c.notes, maxRedeems: c.maxRedeems, redeemsCount: c.redeemsCount, discountKind: c.discountKind,
    discount: c.discount, devMode: c.mode === 'test', status: couponStatus(c), startsAt: iso(c.startsAt), expiresAt: iso(c.expiresAt),
    createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), metadata: {},
  });
  const checkoutView = (k: Checkout) => ({
    id: k.id, externalId: k.externalId, url: payUrl(k.id), amount: k.amount, paidAmount: k.paidAmount,
    items: k.items.map(i => ({ id: i.id, quantity: i.quantity })), status: k.status, methods: k.methods, frequency: k.frequency,
    coupons: k.coupons, devMode: k.mode === 'test', customerId: k.customerId, returnUrl: k.returnUrl, completionUrl: k.completionUrl,
    receiptUrl: null, upSellProductId: null, installmentsCount: null, card: null, customerFee: null,
    dueDate: k.dueDate, interest: k.interest, fine: k.fine, metadata: k.metadata ?? {},
    createdAt: iso(k.createdAt), updatedAt: iso(k.updatedAt),
  });
  const transparentView = async (ch: Charge) => {
    const base = {
      id: ch.id, externalId: ch.externalId ?? null, amount: ch.amount, status: ch.status, devMode: ch.mode === 'test',
      method: ch.kind === 'boleto' ? 'BOLETO' : 'PIX',
      brCode: ch.brCode || null,
      brCodeBase64: ch.brCode ? await QRCode.toDataURL(ch.brCode, { margin: 1, width: 400 }) : null,
      platformFee: ch.fee, customerId: ch.customerId ?? null, coupon: ch.coupon ?? null, discount: ch.discount ?? 0,
      receiptUrl: null, url: payUrl(ch.id),
      createdAt: iso(ch.createdAt), updatedAt: iso(ch.updatedAt ?? ch.createdAt), expiresAt: iso(ch.expiresAt),
      paidAt: iso(ch.paidAt), metadata: ch.metadata ?? {},
    };
    if (ch.kind !== 'boleto' || !ch.boleto) return base;
    return {
      ...base,
      barCode: ch.boleto.barcode, identificationNumber: digits(ch.boleto.digitableLine), dueDate: ch.boleto.dueDate,
      pdfUrl: ch.boleto.pdfUrl && !ch.boleto.pdfUrl.includes('/pay/') ? ch.boleto.pdfUrl : null,
      interest: (ch.extra?.interest as object) ?? null, fine: (ch.extra?.fine as object) ?? null,
    };
  };
  const webhookView = (w: WebhookRecord) => ({
    id: w.id, name: w.name, endpoint: w.endpoint, events: w.events, devMode: w.mode === 'test', v2: true,
    createdAt: iso(w.createdAt), updatedAt: iso(w.updatedAt),
  });
  const refundView = (ch: Charge, originalId: string) => ({
    id: ch.refund!.id, status: ch.refund!.status, amount: ch.refund!.amount, reason: ch.refund!.reason,
    originalId, createdAt: ch.refund!.createdAt,
  });

  // ---------- Clientes ----------
  async function upsertCustomer(merchantId: string, mode: Mode, input: {
    name?: string; email?: string; taxId?: string; cellphone?: string; zipCode?: string; address?: any; metadata?: Record<string, string>;
  }) {
    const taxId = input.taxId ? digits(input.taxId) : undefined;
    const email = input.email?.trim().toLowerCase();
    const cellphone = input.cellphone ? digits(input.cellphone) : undefined;
    const base = { merchantId, mode, deletedAt: null };
    let found: CustomerRecord | null = null;
    if (taxId) found = await store.customers.findOne({ ...base, taxId });
    if (!found && email) found = await store.customers.findOne({ ...base, email });
    if (!found && cellphone) found = await store.customers.findOne({ ...base, cellphone });
    const fields = {
      ...(input.name ? { name: input.name.trim() } : {}), ...(email ? { email } : {}), ...(taxId ? { taxId } : {}),
      ...(cellphone ? { cellphone } : {}), ...(input.zipCode ? { zipCode: digits(input.zipCode) } : {}),
      ...(input.address ? { address: { ...input.address, zipCode: digits(input.address.zipCode), state: input.address.state.toUpperCase() } } : {}),
    };
    if (found) return Object.keys(fields).length ? store.customers.update(found.id, fields) : found;
    const now = new Date();
    const rec: CustomerRecord = {
      id: newId('cust'), merchantId, mode, name: null, email: null, taxId: null, cellphone: null, zipCode: null, address: null,
      metadata: input.metadata ?? null, deletedAt: null, createdAt: now, updatedAt: now, ...fields,
    };
    await store.customers.insert(rec);
    return rec;
  }

  // ---------- Cupons ----------
  async function findCoupon(merchantId: string, mode: Mode, code: string) {
    return store.coupons.findOne({ merchantId, mode, code: code.trim().toUpperCase() });
  }
  async function usableCoupon(merchantId: string, mode: Mode, code: string) {
    const cp = await findCoupon(merchantId, mode, code);
    if (!cp) throw new CouponError(`Could not find coupon ${code}`, 'Cupom não encontrado.');
    const now = new Date();
    if (cp.status !== 'ACTIVE' || (cp.startsAt && cp.startsAt > now)) throw new CouponError('Coupon is not active', 'Este cupom não está ativo.');
    if (cp.expiresAt && cp.expiresAt < now) throw new CouponError('Coupon has expired', 'Este cupom expirou.');
    if (cp.maxRedeems !== -1 && cp.redeemsCount >= cp.maxRedeems) throw new CouponError('Coupon usage limit reached', 'Este cupom já atingiu o limite de usos.');
    return cp;
  }
  function applyCoupon(amount: number, cp: Coupon, allowFree: boolean) {
    const discount = cp.discountKind === 'PERCENTAGE' ? Math.floor((amount * cp.discount) / 10_000) : Math.min(cp.discount, amount);
    const total = amount - discount;
    if (total === 0 && !allowFree) throw new CouponError('Coupon cannot make a transparent charge free', 'Este cupom não pode ser usado nesta compra.');
    if (total > 0 && total < 100) throw new CouponError('Price after coupon must be more than 100 or free.', 'Com este cupom o valor fica abaixo de R$ 1,00.');
    return { discount, total };
  }

  // ---------- Criação de cobranças (provedores existentes) ----------
  interface NewCharge {
    merchantId: string; mode: Mode; amount: number; description?: string; origin: Charge['origin'];
    customer?: { name?: string; email?: string; taxId?: string; cellphone?: string } | null; customerId?: string | null;
    metadata?: Record<string, unknown> | null; checkoutId?: string | null; externalId?: string | null;
    coupon?: string | null; discount?: number; utm?: Utm | null;
  }
  const cleanCustomer = (cu?: NewCharge['customer']) =>
    cu ? Object.fromEntries(Object.entries(cu).filter(([, v]) => v != null && v !== '')) as NonNullable<NewCharge['customer']> : null;

  async function createPix(o: NewCharge & { expiresIn: number; split?: { subAccountId: string; amount: number }[] }) {
    if (d.routePix) {
      const now = new Date();
      const routed = await d.routePix({
        merchantId: o.merchantId, mode: o.mode, amount: o.amount, description: o.description?.slice(0, 140), expiresIn: o.expiresIn, origin: o.origin,
        customer: cleanCustomer(o.customer), split: o.split,
        charge: {
          customer: cleanCustomer(o.customer), metadata: o.metadata ?? null, origin: o.origin, checkoutId: o.checkoutId ?? null, externalId: o.externalId ?? null,
          customerId: o.customerId ?? null, coupon: o.coupon ?? null, discount: o.discount ?? 0, utm: o.utm ?? null, extra: null, refund: null, updatedAt: now,
        },
      });
      if (routed) return routed;
    }
    const provider = d.pixFor(o.mode);
    const ourTxid = rand(provider.txidLength);
    const description = o.description?.slice(0, 140);
    const created = await provider.createCharge({
      txid: ourTxid, amountCents: o.amount, description, expiresIn: o.expiresIn,
      payer: { name: o.customer?.name, taxId: o.customer?.taxId, email: o.customer?.email }, pixKey: await d.merchantKey(o.merchantId, o.mode),
    });
    const { brCode } = created;
    const txid = created.txid ?? ourTxid;
    const now = new Date();
    const ch: Charge = {
      id: newId('pix_char'), merchantId: o.merchantId, mode: o.mode, kind: 'pix', provider: provider.name, txid, amount: o.amount,
      fee: feeFor('pix', await feeTierOf(d.store, o.merchantId), o.amount), description: description ?? null, status: 'PENDING', brCode, boleto: null, customer: cleanCustomer(o.customer),
      metadata: o.metadata ?? null, endToEndId: null, expiresAt: new Date(now.getTime() + o.expiresIn * 1000), paidAt: null, createdAt: now,
      origin: o.origin, checkoutId: o.checkoutId ?? null, externalId: o.externalId ?? null, customerId: o.customerId ?? null,
      coupon: o.coupon ?? null, discount: o.discount ?? 0, utm: o.utm ?? null, extra: null, refund: null, updatedAt: now,
    };
    await store.createCharge(ch);
    return ch;
  }

  async function createBoleto(o: NewCharge & {
    dueDate: string; customer: { name: string; taxId: string; email?: string; cellphone?: string; address?: BoletoAddress | null };
    interest?: { value: number } | null; fine?: { value: number; type: 'PERCENTAGE' | 'FIXED' } | null;
  }) {
    if (o.mode === 'live' && config.boletoProvider === 'none') throw bad('BOLETO is not available for this store');
    const provider = d.boletoFor(o.mode);
    const id = newId('bole');
    // fine: centésimos de % ou centavos → %, limitado a 2% (limite legal); interest: centésimos de % ao mês → %
    const finePercent = o.fine?.value ? Math.min(2, o.fine.type === 'PERCENTAGE' ? o.fine.value / 100 : (o.fine.value / o.amount) * 100) : undefined;
    const interestMonthly = o.interest?.value ? o.interest.value / 100 : undefined;
    const description = (o.description || 'Pagamento').slice(0, 255);
    const r = await provider.createBoleto({
      customId: id, amountCents: o.amount, dueDate: o.dueDate, description, finePercent, interestMonthly,
      customer: { name: o.customer.name, taxId: digits(o.customer.taxId), email: o.customer.email, cellphone: o.customer.cellphone, address: o.customer.address ?? null },
    });
    let brCode = r.brCode ?? '';
    if (!brCode && o.mode === 'test') {
      brCode = buildStaticBrCode({
        pixKey: (await d.merchantKey(o.merchantId, o.mode)) ?? (config.pixKey || 'teste@mariapay.dev'), merchantName: config.merchantName,
        merchantCity: config.merchantCity, amountCents: r.amount, txid: id.replace(/[^A-Za-z0-9]/g, '').slice(-25),
      });
    }
    // sem juros nem multa o boleto vence no dia; com eles continua aberto pelo prazo de carência
    const expires = new Date(`${r.dueDate}T23:59:59-03:00`);
    if (finePercent || interestMonthly) expires.setDate(expires.getDate() + config.boletoGraceDays);
    const now = new Date();
    const ch: Charge = {
      id, merchantId: o.merchantId, mode: o.mode, kind: 'boleto', provider: provider.name, txid: `b${rand(24)}`, amount: r.amount,
      fee: feeFor('boleto', await feeTierOf(d.store, o.merchantId), r.amount), description, status: 'PENDING', brCode,
      boleto: {
        providerChargeId: r.providerChargeId, barcode: r.barcode, digitableLine: r.digitableLine, dueDate: r.dueDate,
        pdfUrl: r.pdfUrl ?? (provider.getPdf ? `${payUrl(id)}/boleto.pdf` : payUrl(id)), installment: null, installments: null, carnetId: null,
      },
      customer: cleanCustomer(o.customer), metadata: o.metadata ?? null, endToEndId: null, expiresAt: expires, paidAt: null, createdAt: now,
      origin: o.origin, checkoutId: o.checkoutId ?? null, externalId: o.externalId ?? null, customerId: o.customerId ?? null,
      coupon: o.coupon ?? null, discount: o.discount ?? 0, utm: o.utm ?? null,
      extra: { interest: o.interest ?? null, fine: o.fine ?? null }, refund: null, updatedAt: now,
    };
    await store.createCharge(ch);
    return ch;
  }

  function checkDueDate(dueDate: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate))) throw bad('dueDate must be a valid date in YYYY-MM-DD format');
    const today = todaySP();
    if (dueDate < today) throw bad('dueDate cannot be in the past');
    if (dueDate > addMonths(today, 12)) throw bad('dueDate cannot be more than 365 days in the future');
  }

  // ---------- Webhooks da v2 ----------
  /**
   * Destinos de um evento da v2: os webhooks cadastrados em /v2/webhooks (do mesmo ambiente, com o evento marcado)
   * e a URL configurada pela v1 em PUT /v1/merchant/webhook. Todos recebem o esquema novo (secret + X-Webhook-Signature).
   */
  async function destinations(merchantId: string, mode: Mode, event: string) {
    const hooks = (await store.webhooks.list({ merchantId, mode, deletedAt: null, disabledAt: null }, { limit: 100 })).items
      .filter(h => h.events.includes(event));
    const out: { url: string; secret: string; hook?: WebhookRecord }[] = hooks.map(h => ({ url: h.endpoint, secret: h.secret, hook: h }));
    const m = await store.getMerchant(merchantId);
    if (m?.webhookUrl && m.webhookSecret) out.push({ url: m.webhookUrl, secret: m.webhookSecret });
    return out;
  }

  async function emit(event: string, o: { ch?: Charge | null; ck?: Checkout | null; reason?: string; merchantId: string; mode: Mode; customerId?: string | null }) {
    const targets = await destinations(o.merchantId, o.mode, event);
    if (!targets.length) return;
    const { ch, ck } = o;
    const custId = ch?.customerId ?? o.customerId ?? ck?.customerId ?? null;
    const rec = custId ? await store.customers.get(custId) : null;
    const raw = rec ?? ch?.customer ?? null;
    const customer = raw ? { id: rec?.id ?? null, name: raw.name ?? null, email: raw.email ?? null, taxId: maskTaxId(raw.taxId) } : null;
    const method = ch ? (ch.kind === 'boleto' ? 'BOLETO' : 'PIX') : (ck?.methods[0] ?? 'PIX');
    const u = ch?.utm ?? null;
    const utms = { source: u?.source ?? null, medium: u?.medium ?? null, campaign: u?.campaign ?? null, term: u?.term ?? null, content: u?.content ?? null };
    const payerInformation = { method, utms, [method]: { name: customer?.name ?? null, taxId: customer?.taxId ?? null, isSameAsCustomer: true } };
    const payment = ch ? { id: ch.id, method, amount: ch.amount, status: ch.status, paidAt: iso(ch.paidAt), endToEndId: ch.endToEndId } : null;
    const data: Record<string, unknown> = ck
      ? {
          checkout: {
            ...checkoutView(ck), amount: ch?.amount ?? 0, platformFee: ch?.fee ?? 0, isUpSell: false, utms,
            coupons: ch?.coupon ? [ch.coupon] : ck.coupons, paidAmount: ck.frequency === 'ONE_TIME' ? ck.paidAmount : null,
          },
          customer, payerInformation, payment,
        }
      : {
          transparent: {
            id: ch!.id, externalId: ch!.externalId ?? null, amount: ch!.amount, customerFee: null,
            paidAmount: ch!.paidAt ? ch!.amount : null, platformFee: ch!.fee, status: ch!.status, items: [], methods: [method],
            frequency: 'ONE_TIME', coupons: ch!.coupon ? [ch!.coupon] : [], devMode: ch!.mode === 'test', customerId: ch!.customerId ?? null,
            createdAt: iso(ch!.createdAt), updatedAt: iso(ch!.updatedAt ?? ch!.createdAt), receiptUrl: null, metadata: ch!.metadata ?? {},
          },
          customer, payerInformation,
        };
    if (o.reason !== undefined) data.reason = o.reason;
    for (const t of targets) {
      const hookId = t.hook?.id;
      deliver({
        url: t.url, secret: t.secret, event,
        // id da entrega: o mesmo em todas as retentativas deste destino
        payload: { id: newId('log'), event, apiVersion: 2, devMode: o.mode === 'test', data },
        isActive: hookId ? async () => { const h = await store.webhooks.get(hookId); return !!h && !h.deletedAt && !h.disabledAt; } : undefined,
        onGone: hookId ? async () => { await store.webhooks.update(hookId, { disabledAt: new Date() }); } : undefined,
      });
    }
  }

  /** Chamado por markPaid quando uma cobrança da v2 é confirmada. */
  async function onPaid(ch: Charge) {
    if (ch.coupon) {
      const cp = await findCoupon(ch.merchantId, ch.mode, ch.coupon);
      if (cp) await store.redeemCoupon(cp.id);
    }
    if (ch.origin === 'transparent' || !ch.checkoutId) return emit('transparent.completed', { ch, merchantId: ch.merchantId, mode: ch.mode });
    let ck = await store.checkouts.get(ch.checkoutId);
    if (!ck) return;
    if (ck.frequency === 'ONE_TIME') {
      if (ck.status === 'PENDING') ck = await store.checkouts.update(ck.id, { status: 'PAID', paidAmount: ch.amount, customerId: ck.customerId ?? ch.customerId ?? null });
      // um pagamento por checkout: as outras tentativas pendentes são canceladas
      const others = await store.chargeRepo.list({ checkoutId: ck.id, status: 'PENDING' } as any, { limit: 100 });
      for (const o of others.items) if (o.id !== ch.id) await store.updateCharge(o.id, { status: 'CANCELLED' });
    }
    await emit('checkout.completed', { ch, ck, merchantId: ch.merchantId, mode: ch.mode });
  }

  // ---------- Reembolso ----------
  /** Um reembolso por vez por loja e ambiente (na memória do processo). */
  const refundLocks = new Set<string>();

  /**
   * Reembolso: sempre do valor total, sai do saldo do lojista e a taxa da venda não volta
   * (REFUND_RETURNS_FEE=true faz a taxa voltar). Sem saldo suficiente, é recusado.
   */
  async function refundCharge(ch: Charge, reason?: string) {
    if (ch.status === 'REFUNDED') throw bad('Esta cobrança já foi reembolsada.');
    if (ch.kind === 'boleto') throw bad('Método de pagamento não suportado para reembolso.');
    if (ch.status !== 'PAID') throw bad('Só é possível reembolsar cobranças pagas. O status atual desta cobrança não permite reembolso.');
    const lock = `${ch.merchantId}:${ch.mode}`;
    if (refundLocks.has(lock)) throw bad('Outro reembolso está em andamento para esta loja. Tente novamente em instantes.');
    refundLocks.add(lock);
    try {
      const now = await store.getCharge(ch.id, ch.merchantId);
      if (!now || now.status === 'REFUNDED') throw bad('Esta cobrança já foi reembolsada.');
      const feeReturned = refundReturnsFee();
      const balance = await store.summary(ch.merchantId, ch.mode);
      if (balance.net + (feeReturned ? ch.fee : 0) < ch.amount) throw bad('Saldo insuficiente para realizar o reembolso.');
      const refundId = newId('tran');
      let status: 'COMPLETE' | 'PROCESSING' = 'COMPLETE';
      let providerId: string | null = null;
      if (ch.mode === 'live') {
        const p = d.pixFor('live', ch.provider);
        if (!p.refund) throw bad(p.name === 'cora' ? 'Reembolso indisponível para este provedor no momento.' : 'Reembolso automático exige PIX_PROVIDER=inter, woovi ou efi. Faça a devolução pelo app do seu banco.');
        if (!ch.endToEndId && !p.refundByTxid) throw bad('Não foi possível identificar o Pix desta cobrança para reembolso. Entre em contato com o suporte.');
        try {
          const r = await p.refund({ endToEndId: ch.endToEndId ?? '', refundId, amountCents: ch.amount, reason, txid: ch.txid });
          status = r.status; providerId = r.providerId;
        } catch (e) {
          console.error(`[refund] ${ch.id}: o banco recusou a devolução:`, (e as Error).message);
          throw bad('Falha ao processar o reembolso.');
        }
      }
      return await store.updateCharge(ch.id, {
        status: 'REFUNDED',
        refund: { id: refundId, status, amount: ch.amount, reason: reason ?? null, providerId, feeReturned, createdAt: new Date().toISOString() },
      });
    } finally {
      refundLocks.delete(lock);
    }
  }

  async function afterCheckoutRefund(ch: Charge, reason?: string) {
    let ck = ch.checkoutId ? await store.checkouts.get(ch.checkoutId) : null;
    if (ck && ck.frequency === 'ONE_TIME') {
      const stillPaid = await store.chargeRepo.findOne({ checkoutId: ck.id, status: 'PAID' } as any);
      if (!stillPaid) ck = await store.checkouts.update(ck.id, { status: 'REFUNDED' });
    }
    await emit('checkout.refunded', { ch, ck, reason: reason ?? 'Refund completed', merchantId: ch.merchantId, mode: ch.mode });
  }

  // ---------- Página hospedada ----------
  const payLimiter = rateLimiter(5);

  async function hostedState(ck: Checkout, flags: { skipCustomer?: boolean; redeemed?: boolean }): Promise<HostedState> {
    const m = await store.getMerchant(ck.merchantId);
    const cust = ck.customerId ? await store.customers.get(ck.customerId) : null;
    const final =
      flags.redeemed ? 'REDEEMED'
      : ck.frequency === 'ONE_TIME' && ck.status !== 'PENDING' ? ck.status
      : ck.frequency === 'MULTIPLE_PAYMENTS' && ck.status !== 'ACTIVE' ? 'CANCELLED'
      : null;
    return {
      id: ck.id, merchantName: m?.name ?? 'Loja', items: ck.items, amount: ck.amount,
      methods: ck.methods.filter(x => x === 'PIX' || x === 'BOLETO') as ('PIX' | 'BOLETO')[], boletoMin: BOLETO_MIN_CENTS,
      acceptsCoupons: ck.coupons.length > 0, devMode: ck.mode === 'test', final, completionUrl: ck.completionUrl, returnUrl: ck.returnUrl,
      customer: cust && !cust.deletedAt ? { name: cust.name ?? '', email: cust.email ?? '', taxId: cust.taxId ?? '', cellphone: cust.cellphone ?? '' } : null,
      skipCustomer: !!flags.skipCustomer,
    };
  }

  /** Boleto oferecido para este total? (R$ 10,00 ou mais; total zero não gera cobrança) */
  const boletoOk = (ck: Checkout, total: number) => ck.methods.includes('BOLETO') && (total === 0 || total >= BOLETO_MIN_CENTS);

  async function quote(ck: Checkout, code?: string) {
    if (!code) return { subtotal: ck.amount, discount: 0, total: ck.amount, coupon: null as string | null, boletoAvailable: boletoOk(ck, ck.amount) };
    const upper = code.trim().toUpperCase();
    if (!ck.coupons.includes(upper)) throw new CouponError('Coupon not accepted in this checkout', 'Cupom não encontrado.');
    const cp = await usableCoupon(ck.merchantId, ck.mode, upper);
    const { discount, total } = applyCoupon(ck.amount, cp, true);
    if (total > 0 && ck.methods.length === 1 && ck.methods[0] === 'BOLETO' && total < BOLETO_MIN_CENTS) throw new CouponError(`${BOLETO_MIN_MESSAGE} (${BOLETO_MIN_CENTS} centavos)`, `${BOLETO_MIN_MESSAGE}. Com este cupom o valor fica abaixo disso.`);
    // com Pix e boleto o cupom vale, mas o boleto some da página se o total ficar abaixo do mínimo
    return { subtotal: ck.amount, discount, total, coupon: upper, boletoAvailable: boletoOk(ck, total) };
  }

  // ---------- Rotas ----------
  function mount(app: Hono<{ Variables: Vars }>) {
    const ok = (c: C, data: unknown) => c.json({ data, success: true, error: null });
    const okList = <T>(c: C, p: Paged<T>, map: (x: T) => unknown) =>
      Promise.all(p.items.map(map)).then(data => c.json({ data, success: true, error: null, pagination: { hasMore: p.hasMore, next: p.next, before: p.before } }));
    const json = async (c: C) => c.req.json().catch(() => ({}));
    const q = (c: C, k: string) => c.req.query(k) || undefined;
    const idFrom = async (c: C) => {
      const id = q(c, 'id') ?? ((await json(c)) as any)?.id;
      if (!id || typeof id !== 'string') throw new HttpError(422, "Property 'id' is missing");
      return id;
    };
    const scope = (c: C) => ({ merchantId: c.get('merchantId'), mode: c.get('mode') });
    const pageOf = (c: C): Page => {
      const limit = q(c, 'limit') ? Number(q(c, 'limit')) : 100;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(422, 'limit must be an integer between 1 and 100');
      for (const k of ['startDate', 'endDate']) {
        const v = q(c, k);
        if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '2024-01-01')) throw new HttpError(422, `${k} must be a date in YYYY-MM-DD format, from 2024-01-01`);
      }
      return { limit, after: q(c, 'after'), before: q(c, 'before'), startDate: q(c, 'startDate'), endDate: q(c, 'endDate') };
    };
    const route = (method: 'get' | 'post', path: string, perm: Permission, h: (c: C) => Promise<Response>) =>
      app[method](`/v2${path}`, async c => {
        if (!hasPermission(c.get('permissions'), perm)) throw new HttpError(401, 'Insufficient permissions');
        return h(c as C);
      });

    // ===== Produtos =====
    route('post', '/products/create', 'PRODUCT:CREATE', async c => {
      const b = parse(productSchema, await json(c));
      const s = scope(c);
      if (b.price < 1) throw bad('price must be at least 1');
      if (b.currency.toUpperCase() !== 'BRL') throw bad('Only BRL is supported');
      if (b.trialDays !== undefined && (b.trialDays < 1 || b.trialDays > 90)) throw bad('trialDays must be between 1 and 90');
      if (await store.products.findOne({ ...s, externalId: b.externalId })) throw bad('Product with externalId already exists');
      const now = new Date();
      const p: Product = {
        id: newId('prod'), ...s, externalId: b.externalId, name: b.name, description: b.description ?? null, price: b.price, currency: 'BRL',
        imageUrl: b.imageUrl ?? b.image ?? null, fileUrl: b.fileUrl ?? null, cycle: b.cycle ?? null,
        trialDays: b.cycle ? b.trialDays ?? null : null, status: 'ACTIVE', createdAt: now, updatedAt: now,
      };
      await store.products.insert(p);
      return ok(c, productView(p));
    });
    route('get', '/products/list', 'PRODUCT:READ', async c => {
      const st = q(c, 'status');
      const status = st === 'ARCHIVED' || st === 'INACTIVE' ? 'ARCHIVED' : 'ACTIVE';
      const p = await store.products.list({ ...scope(c), status, id: q(c, 'id'), externalId: q(c, 'externalId'), name: q(c, 'name') }, pageOf(c));
      return okList(c, p, productView);
    });
    route('get', '/products/get', 'PRODUCT:READ', async c => {
      const [id, externalId, name] = [q(c, 'id'), q(c, 'externalId'), q(c, 'name')];
      if (!id && !externalId && !name) throw bad('Provide id, externalId or name');
      const p = await store.products.findOne({ ...scope(c), status: 'ACTIVE', id, externalId, name });
      if (!p) throw bad('Product not found');
      return ok(c, productView(p));
    });
    route('post', '/products/delete', 'PRODUCT:DELETE', async c => {
      const p = await store.products.findOne({ ...scope(c), id: await idFrom(c), status: 'ACTIVE' });
      if (!p) throw bad('Product not found');
      return ok(c, productView(await store.products.update(p.id, { status: 'ARCHIVED' })));
    });

    // ===== Clientes =====
    route('post', '/customers/create', 'CUSTOMER:CREATE', async c => {
      const b = parse(customerSchema, await json(c));
      if (b.taxId && !isTaxId(b.taxId)) throw bad('Invalid taxId');
      if (b.zipCode && digits(b.zipCode).length !== 8) throw bad('Invalid zipCode');
      if (b.address && digits(b.address.zipCode).length !== 8) throw bad('Invalid address.zipCode');
      if (b.address && b.address.state.trim().length !== 2) throw bad('address.state must be 2 characters long');
      const s = scope(c);
      return ok(c, customerView(await upsertCustomer(s.merchantId, s.mode, b)));
    });
    route('get', '/customers/list', 'CUSTOMER:READ', async c => {
      const p = await store.customers.list({
        ...scope(c), deletedAt: null, id: q(c, 'id'), email: q(c, 'email')?.toLowerCase(), name: q(c, 'name'),
        taxId: q(c, 'taxId') ? digits(q(c, 'taxId')!) : undefined, cellphone: q(c, 'cellphone') ? digits(q(c, 'cellphone')!) : undefined,
      }, pageOf(c));
      return okList(c, p, customerView);
    });
    route('get', '/customers/get', 'CUSTOMER:READ', async c => {
      const [id, email, taxId] = [q(c, 'id'), q(c, 'email'), q(c, 'taxId')];
      if (!id && !email && !taxId) throw bad('Provide id, email or taxId');
      if (email && !z.string().email().safeParse(email).success) throw new HttpError(422, "Expected string to match 'email' format");
      const cu = await store.customers.findOne({ ...scope(c), deletedAt: null, id, email: email?.toLowerCase(), taxId: taxId ? digits(taxId) : undefined });
      if (!cu) throw bad('Customer not found');
      return ok(c, customerView(cu));
    });
    route('post', '/customers/delete', 'CUSTOMER:DELETE', async c => {
      const cu = await store.customers.findOne({ ...scope(c), id: await idFrom(c), deletedAt: null });
      if (!cu) throw bad('Customer not found');
      return ok(c, customerView(await store.customers.update(cu.id, { deletedAt: new Date() })));
    });

    // ===== Cupons =====
    route('post', '/coupons/create', 'COUPON:CREATE', async c => {
      const b = parse(couponSchema, await json(c));
      const s = scope(c);
      const code = b.code.toUpperCase();
      const existing = await store.coupons.findOne({ ...s, code });
      if (existing) return ok(c, couponView(existing)); // mesmo código: devolve o existente e ignora os valores novos
      if (b.maxRedeems === 0 || b.maxRedeems < -1) throw bad('maxRedeems must be -1 or a positive integer');
      if (b.discount < 0) throw bad('discount must not be negative');
      if (b.discountKind === 'PERCENTAGE' && b.discount > 10_000) throw bad('Discount must be at most 10000 (100%)');
      if (b.discountKind === 'FIXED' && b.discount < 100) throw bad('Discount must be greater than 100');
      const date = (v: string | undefined, k: string) => {
        if (!v) return null;
        const t = new Date(v);
        if (Number.isNaN(+t)) throw bad(`Invalid ${k}: use an ISO 8601 date`);
        return t;
      };
      const startsAt = date(b.startsAt, 'startsAt'), expiresAt = date(b.expiresAt, 'expiresAt');
      const tomorrow = new Date(`${addDays(todaySP(), 1)}T00:00:00-03:00`);
      if (startsAt && startsAt < tomorrow) throw bad('Coupon start date must be after today');
      if (expiresAt && expiresAt < tomorrow) throw bad('Coupon end date must be after today');
      if (startsAt && expiresAt && startsAt > expiresAt) throw bad('Coupon start date must be before end date');
      const now = new Date();
      const cp: Coupon = {
        id: newId('cpn'), ...s, code, notes: b.notes ?? null, maxRedeems: b.maxRedeems, redeemsCount: 0, discountKind: b.discountKind,
        discount: b.discount, startsAt, expiresAt, status: 'ACTIVE', createdAt: now, updatedAt: now,
      };
      try { await store.coupons.insert(cp); } catch {
        const again = await store.coupons.findOne({ ...s, code });
        if (again) return ok(c, couponView(again));
        throw new HttpError(500, 'Erro ao criar o cupom');
      }
      return ok(c, couponView(cp));
    });
    route('get', '/coupons/list', 'COUPON:READ', async c => {
      const st = q(c, 'status');
      const status = st === 'ACTIVE' || st === 'EXPIRED' ? 'ACTIVE' : st === 'DISABLED' || st === 'INACTIVE' ? 'DISABLED' : undefined;
      const p = await store.coupons.list({ ...scope(c), status, code: q(c, 'id')?.toUpperCase() }, pageOf(c));
      if (st === 'ACTIVE' || st === 'EXPIRED') p.items = p.items.filter(x => couponStatus(x) === st);
      return okList(c, p, couponView);
    });
    route('get', '/coupons/get', 'COUPON:READ', async c => {
      const cp = await findCoupon(c.get('merchantId'), c.get('mode'), await idFrom(c));
      if (!cp) throw bad('Coupon not found');
      return ok(c, couponView(cp));
    });
    route('post', '/coupons/delete', 'COUPON:DELETE', async c => {
      const cp = await findCoupon(c.get('merchantId'), c.get('mode'), await idFrom(c));
      if (!cp) throw bad('Coupon not found');
      await store.coupons.remove(cp.id);
      return ok(c, couponView(cp));
    });
    route('post', '/coupons/toggle', 'COUPON:UPDATE', async c => {
      const cp = await findCoupon(c.get('merchantId'), c.get('mode'), await idFrom(c));
      if (!cp) throw bad('Coupon not found');
      return ok(c, couponView(await store.coupons.update(cp.id, { status: cp.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })));
    });

    // ===== Checkout hospedado e links de pagamento =====
    const mountCheckout = (prefix: string, frequency: Checkout['frequency']) => {
      const isLink = frequency === 'MULTIPLE_PAYMENTS';
      route('post', `${prefix}/create`, 'CHECKOUT:CREATE', async c => {
        const b = parse(checkoutSchema, await json(c));
        const s = scope(c);
        if (isLink && b.customerId) throw bad('You cannot pass a customer for a checkout with multiple payments frequency');
        if (b.upSellProductId) throw bad(isLink ? 'upSellProductId is not supported on payment links' : 'Upsell is not available yet');
        const methods = [...new Set(b.methods ?? ['PIX'])];
        if (!methods.length) throw bad('At least one payment method is required');
        const unavailable = methods.find(m => m !== 'PIX' && m !== 'BOLETO');
        if (unavailable) throw bad(`${unavailable === 'CARD' ? 'CARD' : unavailable} not available yet`);
        if (b.card) throw bad('card.maxInstallments requires CARD in methods');
        for (const k of ['returnUrl', 'completionUrl'] as const) if (b[k] && !/^https?:\/\//i.test(b[k]!)) throw bad(`${k} must use http or https only`);
        const boleto = methods.includes('BOLETO');
        if (b.dueDate && !boleto) throw bad('dueDate requires BOLETO in methods');
        if ((b.interest || b.fine) && !boleto) throw bad('interest/fine requires BOLETO in methods');
        if (b.dueDate) checkDueDate(b.dueDate);
        if (boleto && s.mode === 'live' && config.boletoProvider === 'none') throw bad('BOLETO is not available for this store');
        if (b.externalId) {
          const existing = await store.checkouts.findOne({ ...s, frequency, externalId: b.externalId });
          if (existing) return ok(c, checkoutView(existing));
        }
        const items: Checkout['items'] = [];
        for (const it of b.items) {
          const p = (await store.products.findOne({ ...s, id: it.id, status: 'ACTIVE' })) ?? (await store.products.findOne({ ...s, externalId: it.id, status: 'ACTIVE' }));
          if (!p) throw bad(`Product ${it.id} not found`);
          if (p.cycle) throw bad(`Product ${it.id} is a subscription product`);
          if (!items.some(x => x.id === p.id)) items.push({ id: p.id, quantity: it.quantity, name: p.name, price: p.price });
        }
        const amount = items.reduce((t, i) => t + i.price * i.quantity, 0);
        if (amount < 100) throw bad('Total price must be at least 100 cents');
        if (boleto && amount < BOLETO_MIN_CENTS) throw bad(`${BOLETO_MIN_MESSAGE} (${BOLETO_MIN_CENTS} centavos)`);
        const coupons = [...new Set((b.coupons ?? []).map(x => x.trim().toUpperCase()))];
        const missing: string[] = [];
        for (const code of coupons) if (!(await findCoupon(s.merchantId, s.mode, code))) missing.push(code);
        if (missing.length) throw bad(`Could not find coupons ${missing.join(', ')}`);
        if (b.customerId && !(await store.customers.findOne({ ...s, id: b.customerId, deletedAt: null }))) throw bad('Customer not found');
        const now = new Date();
        const ck: Checkout = {
          id: newId('bill'), ...s, frequency, externalId: b.externalId ?? null, items, amount, paidAmount: null, methods, coupons,
          status: isLink ? 'ACTIVE' : 'PENDING', customerId: b.customerId ?? null, returnUrl: b.returnUrl ?? null,
          completionUrl: b.completionUrl ?? null, dueDate: b.dueDate ?? null, interest: b.interest ?? null, fine: b.fine ?? null,
          metadata: b.metadata ?? null, createdAt: now, updatedAt: now,
        };
        try { await store.checkouts.insert(ck); } catch (e) {
          const again = b.externalId ? await store.checkouts.findOne({ ...s, frequency, externalId: b.externalId }) : null;
          if (again) return ok(c, checkoutView(again));
          throw e;
        }
        return ok(c, checkoutView(ck));
      });
      route('get', `${prefix}/list`, 'CHECKOUT:READ', async c => {
        const p = await store.checkouts.list({
          ...scope(c), frequency, id: q(c, 'id'), externalId: q(c, 'externalId'), status: q(c, 'status'), customerId: q(c, 'customerId'),
        }, pageOf(c));
        return okList(c, p, checkoutView);
      });
      route('get', `${prefix}/get`, 'CHECKOUT:READ', async c => {
        const [id, externalId, customerId] = [q(c, 'id'), q(c, 'externalId'), q(c, 'customerId')];
        if (!id && !externalId && !customerId) throw bad('Provide id, externalId or customerId');
        const ck = await store.checkouts.findOne({ ...scope(c), frequency, id, externalId, customerId });
        if (!ck) throw bad('Billing not found');
        return ok(c, checkoutView(ck));
      });
      route('post', `${prefix}/refund`, 'REFUND:CREATE', async c => {
        const b = parse(refundSchema, await json(c));
        const s = scope(c);
        let ch: Charge | null = null;
        let originalId = b.id;
        if (b.id.startsWith('bill_')) {
          if (isLink) throw bad('Use o publicId da cobrança individual (char_, pix_char_ ou card_), não do link de pagamento.');
          const ck = await store.checkouts.findOne({ ...s, id: b.id });
          if (!ck) throw bad('Cobrança não encontrada.');
          if (ck.frequency !== frequency) throw bad('Use a rota /v2/payment-links/refund para reembolsar pagamentos de links de pagamento.');
          ch = await store.chargeRepo.findOne({ ...s, checkoutId: ck.id, status: 'PAID' } as any);
          if (!ch && (await store.chargeRepo.findOne({ ...s, checkoutId: ck.id, status: 'REFUNDED' } as any))) throw bad('Esta cobrança já foi reembolsada.');
          if (!ch) throw bad('Só é possível reembolsar cobranças pagas. O status atual desta cobrança não permite reembolso.');
        } else if (/^(pix_char|char|card)_/.test(b.id)) {
          ch = await store.chargeRepo.findOne({ ...s, id: b.id } as any);
          if (!ch) throw bad('Cobrança não encontrada.');
          if (ch.origin === 'transparent') throw bad('Use a rota /v2/transparents/refund para reembolsar cobranças transparentes.');
          if (ch.origin === 'v1') throw bad('Esta cobrança foi criada pela API v1 e não tem reembolso pela v2.');
          if (!isLink && ch.origin === 'link') throw bad('Use a rota /v2/payment-links/refund para reembolsar pagamentos de links de pagamento.');
          if (isLink && ch.origin === 'checkout') throw bad('Use a rota /v2/checkouts/refund para reembolsar cobranças únicas.');
          originalId = isLink ? ch.id : ch.checkoutId ?? ch.id;
        } else {
          throw bad(isLink ? 'Identificador inválido para esta rota. Use char_, pix_char_ ou card_.' : 'Identificador inválido para esta rota. Use bill_, char_, pix_char_ ou card_.');
        }
        const u = await refundCharge(ch, b.reason);
        await afterCheckoutRefund(u, b.reason);
        return ok(c, refundView(u, originalId));
      });
    };
    mountCheckout('/checkouts', 'ONE_TIME');
    mountCheckout('/payment-links', 'MULTIPLE_PAYMENTS');

    // ===== Checkout transparente =====
    const loadTransparent = async (c: C, id: string) => {
      const ch = await store.chargeRepo.findOne({ ...scope(c), id, origin: 'transparent' } as any);
      return ch;
    };
    route('post', '/transparents/create', 'TRANSPARENT:CREATE', async c => {
      const { method, data: b } = parse(transparentSchema, await json(c));
      const s = scope(c);
      if (method === 'CARD') throw bad('CARD not available yet');
      const routerSplits = !!b.splits?.length && method === 'PIX' && !!d.routerSplitsFor && (await d.routerSplitsFor(scope(c).merchantId, scope(c).mode));
      if (b.splits?.length && !routerSplits) throw bad('Split para subcontas não está habilitado para esta loja');
      if (b.ensureSameTaxId) throw bad(b.customer?.taxId ? 'ensureSameTaxId is not supported by the current PIX provider' : 'ensureSameTaxId requires a customer with taxId');
      if (b.customer && !isTaxId(b.customer.taxId)) throw bad('Invalid taxId');
      if (method === 'PIX' && (b.interest || b.fine || b.dueDate)) throw bad('dueDate, interest and fine require BOLETO');

      if (method === 'PIX' && b.externalId) {
        const pend = await store.chargeRepo.findOne({ ...s, origin: 'transparent', kind: 'pix', externalId: b.externalId, status: 'PENDING' } as any);
        if (pend) {
          const fresh = await d.refresh(pend);
          if (fresh.status === 'PENDING') return ok(c, await transparentView(fresh));
        }
      }
      let amount = b.amount, discount = 0, coupon: string | null = null;
      if (method === 'PIX' && amount < 100) throw bad('amount must be at least 100');
      if (method === 'BOLETO' && amount < BOLETO_MIN_CENTS) throw bad(`${BOLETO_MIN_MESSAGE} (${BOLETO_MIN_CENTS} centavos)`);
      if (b.coupon) {
        const cp = await usableCoupon(s.merchantId, s.mode, b.coupon);
        ({ discount, total: amount } = applyCoupon(amount, cp, false));
        coupon = cp.code;
        if (method === 'BOLETO' && amount < BOLETO_MIN_CENTS) throw bad(`${BOLETO_MIN_MESSAGE} (${BOLETO_MIN_CENTS} centavos)`);
      }
      const customer = b.customer ? await upsertCustomer(s.merchantId, s.mode, b.customer) : null;
      const common = {
        ...s, amount, description: b.description, origin: 'transparent' as const, customer: b.customer ?? null, customerId: customer?.id ?? null,
        metadata: b.metadata ?? null, externalId: b.externalId ?? null, coupon, discount, utm: b.utm ?? null,
      };
      let ch: Charge;
      if (method === 'PIX') {
        const expiresIn = b.expiresIn ?? 3600;
        if (expiresIn < 300) throw bad('expiresIn must be at least 300 seconds');
        if (expiresIn > 60 * 60 * 24 * 30) throw bad('expiresIn must be at most 2592000 seconds (30 days)');
        ch = await createPix({ ...common, expiresIn, ...(routerSplits ? { split: b.splits } : {}) });
      } else {
        if (!b.customer) throw bad('BOLETO requires customer with name and taxId');
        const dueDate = b.dueDate ?? addBusinessDays(todaySP(), 3);
        checkDueDate(dueDate);
        ch = await createBoleto({ ...common, customer: { ...b.customer, address: b.customer.address ?? customer?.address ?? null }, dueDate, interest: b.interest ?? null, fine: b.fine ?? null });
      }
      return ok(c, await transparentView(ch));
    });
    route('get', '/transparents/list', 'TRANSPARENT:READ', async c => {
      const m = q(c, 'method');
      const kind = m === 'PIX' || m === 'PIX_QRCODE' ? 'pix' : m === 'BOLETO' ? 'boleto' : m === 'CARD' ? 'card' : undefined;
      const p = await store.chargeRepo.list({
        ...scope(c), origin: 'transparent', kind, id: q(c, 'id'), externalId: q(c, 'externalId'), status: q(c, 'status'),
      } as any, pageOf(c));
      return okList(c, p, transparentView);
    });
    route('get', '/transparents/get', 'TRANSPARENT:READ', async c => {
      const ch = await loadTransparent(c, await idFrom(c));
      if (!ch) throw bad('Transparent charge not found');
      return ok(c, await transparentView(await d.refresh(ch)));
    });
    route('get', '/transparents/check', 'TRANSPARENT:READ', async c => {
      const ch = await loadTransparent(c, await idFrom(c));
      if (!ch || ch.kind !== 'pix') throw bad('Pix QR Code not found');
      const f = await d.refresh(ch);
      return ok(c, { id: f.id, status: f.status, expiresAt: iso(f.expiresAt) });
    });
    route('post', '/transparents/simulate-payment', 'TRANSPARENT:CREATE', async c => {
      if (c.get('mode') !== 'test' && !d.liveSimulation?.()) throw bad('Simulate payment is only available in dev mode');
      const ch = await loadTransparent(c, await idFrom(c));
      if (!ch || ch.kind !== 'pix' || ch.status !== 'PENDING') throw bad('Pix QR Code not found');
      if (ch.mode === 'live') return ok(c, await transparentView(await d.simulateLive!(ch))); // stage da Cora
      return ok(c, await transparentView(await d.markPaid(ch, `E${rand(31)}`)));
    });
    route('post', '/transparents/refund', 'REFUND:CREATE', async c => {
      const b = parse(refundSchema, await json(c));
      if (!/^(pix_char|char|card)_/.test(b.id)) throw bad('Identificador inválido para esta rota. Use char_, pix_char_ ou card_.');
      const ch = await store.chargeRepo.findOne({ ...scope(c), id: b.id } as any);
      if (!ch) throw bad('Cobrança não encontrada.');
      if (ch.origin !== 'transparent') throw bad('Use a rota /v2/checkouts/refund ou /v2/payment-links/refund para esta cobrança.');
      const u = await refundCharge(ch, b.reason);
      await emit('transparent.refunded', { ch: u, reason: b.reason ?? 'Refund completed', merchantId: u.merchantId, mode: u.mode });
      return ok(c, refundView(u, u.id));
    });

    // ===== Webhooks =====
    route('post', '/webhooks/create', 'WEBHOOK:CREATE', async c => {
      const b = parse(webhookSchema, await json(c));
      const s = scope(c);
      if (b.secret !== undefined && b.secret.length < WEBHOOK_SECRET_MIN) throw bad(`Webhook secret must be at least ${WEBHOOK_SECRET_MIN} characters long`);
      const endpoint = await validateWebhookUrl(b.endpoint, { allowInsecure: d.allowInsecureWebhooks });
      const events = [...new Set(b.events)];
      const same = (a: string[], z2: string[]) => a.length === z2.length && [...a].sort().join() === [...z2].sort().join();
      const active = await store.webhooks.list({ ...s, deletedAt: null }, { limit: 100 });
      if (active.items.some(h => h.endpoint === endpoint && same(h.events, events))) throw bad('A webhook with this configuration already exists');
      const generated = b.secret === undefined;
      const now = new Date();
      const w: WebhookRecord = {
        id: `webh_${s.mode === 'test' ? 'dev' : 'prod'}_${rand(24)}`, ...s, name: b.name, endpoint, secret: b.secret ?? rand(64), events,
        disabledAt: null, deletedAt: null, createdAt: now, updatedAt: now,
      };
      await store.webhooks.insert(w);
      return ok(c, { ...webhookView(w), ...(generated ? { secret: w.secret } : {}) });
    });
    route('get', '/webhooks/list', 'WEBHOOK:READ', async c => {
      const search = q(c, 'search')?.toLowerCase();
      const page = search ? { ...pageOf(c), limit: 100, after: undefined, before: undefined } : pageOf(c);
      const p = await store.webhooks.list({ ...scope(c), deletedAt: null, id: q(c, 'id') }, page);
      if (search) {
        p.items = p.items.filter(h => [h.name, h.id, h.endpoint].some(v => v.toLowerCase().includes(search)));
        Object.assign(p, { hasMore: false, next: null, before: null });
      }
      return okList(c, p, webhookView);
    });
    route('get', '/webhooks/get', 'WEBHOOK:READ', async c => {
      const w = await store.webhooks.findOne({ ...scope(c), id: await idFrom(c), deletedAt: null });
      if (!w) throw bad('Webhook not found');
      return ok(c, webhookView(w));
    });
    route('post', '/webhooks/delete', 'WEBHOOK:DELETE', async c => {
      const w = await store.webhooks.findOne({ ...scope(c), id: await idFrom(c), deletedAt: null });
      if (!w) throw bad('Webhook not found');
      await store.webhooks.update(w.id, { deletedAt: new Date() });
      return c.json({ success: true, error: null }); // sem o campo data
    });

    app.all('/v2/*', c => c.json({ data: null, success: false, error: 'Invalid API call' }, 404));
  }

  /** Rotas públicas da página de pagamento (/pay/bill_...) */
  function mountHosted(app: Hono<any>) {
    const load = async (id: string) => (id.startsWith('bill_') ? store.checkouts.get(id) : null);
    const fail = (c: Context, error: string, status: 400 | 404 | 429 = 400) => c.json({ data: null, error }, status);

    app.get('/pay/:id/quote', async c => {
      const ck = await load(c.req.param('id'));
      if (!ck) return fail(c, 'Pagamento não encontrado', 404);
      try {
        return c.json({ data: await quote(ck, c.req.query('coupon') || undefined), error: null });
      } catch (e) {
        if (e instanceof CouponError) return fail(c, e.pt);
        throw e;
      }
    });

    app.post('/pay/:id/start', async c => {
      const ck = await load(c.req.param('id'));
      if (!ck) return fail(c, 'Pagamento não encontrado', 404);
      if (!payLimiter(ck.id).allowed) return fail(c, 'Muitas tentativas. Espere um instante.', 429);
      const r = startSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!r.success) return fail(c, 'Dados inválidos.');
      const b = r.data;
      if (ck.frequency === 'ONE_TIME' && ck.status !== 'PENDING') return fail(c, 'Este pagamento já foi concluído.');
      if (ck.frequency === 'MULTIPLE_PAYMENTS' && ck.status !== 'ACTIVE') return fail(c, 'Este link não está mais disponível.');
      if (!ck.methods.includes(b.method)) return fail(c, 'Forma de pagamento indisponível.');

      let q2;
      try { q2 = await quote(ck, b.coupon); } catch (e) {
        if (e instanceof CouponError) return fail(c, e.pt);
        throw e;
      }
      if (b.method === 'BOLETO' && q2.total > 0 && q2.total < BOLETO_MIN_CENTS) return fail(c, `${BOLETO_MIN_MESSAGE}.`);

      // dados do cliente: cadastro do checkout, ou o formulário
      const known = ck.customerId ? await store.customers.get(ck.customerId) : null;
      const form = b.customer ?? {};
      const cu = {
        name: (form.name || known?.name || '').trim(), email: (form.email || known?.email || '').trim(),
        taxId: digits(form.taxId || known?.taxId || ''), cellphone: digits(form.cellphone || known?.cellphone || ''),
      };
      const skip = !!b.skipCustomer && b.method === 'PIX' && !known;
      if (!skip) {
        if (cu.name.length < 2) return fail(c, 'Informe seu nome completo.');
        if (!z.string().email().safeParse(cu.email).success) return fail(c, 'Informe um e-mail válido.');
        if (!isTaxId(cu.taxId)) return fail(c, 'Informe um CPF ou CNPJ válido.');
      }
      const record = skip ? null : await upsertCustomer(ck.merchantId, ck.mode, { ...cu, cellphone: cu.cellphone || undefined });
      if (record && ck.frequency === 'ONE_TIME' && !ck.customerId) await store.checkouts.update(ck.id, { customerId: record.id });

      const utm = b.utm && Object.values(b.utm).some(Boolean) ? b.utm : null;
      // cupom de 100%: fecha sem cobrança
      if (q2.total === 0) {
        const cp = await findCoupon(ck.merchantId, ck.mode, q2.coupon!);
        if (cp) await store.redeemCoupon(cp.id);
        let ckNow = ck;
        if (ck.frequency === 'ONE_TIME') ckNow = await store.checkouts.update(ck.id, { status: 'REDEEMED', paidAmount: 0, customerId: ck.customerId ?? record?.id ?? null });
        await emit('checkout.completed', { ck: ckNow, merchantId: ck.merchantId, mode: ck.mode, customerId: record?.id ?? null });
        return c.json({ data: { url: `/pay/${ck.id}?redeemed=1` }, error: null });
      }

      const common = {
        merchantId: ck.merchantId, mode: ck.mode, amount: q2.total, origin: (ck.frequency === 'ONE_TIME' ? 'checkout' : 'link') as Charge['origin'],
        description: ck.items.map(i => (i.quantity > 1 ? `${i.quantity}x ${i.name}` : i.name)).join(', '),
        customer: skip ? null : { name: cu.name, email: cu.email, taxId: cu.taxId, ...(cu.cellphone ? { cellphone: cu.cellphone } : {}) },
        customerId: record?.id ?? null, metadata: ck.metadata, checkoutId: ck.id, externalId: ck.externalId, coupon: q2.coupon, discount: q2.discount, utm,
      };
      try {
        const ch = b.method === 'PIX'
          ? await createPix({ ...common, expiresIn: 3600 })
          : await createBoleto({ ...common, customer: { name: cu.name, taxId: cu.taxId, email: cu.email, address: known?.address ?? record?.address ?? null }, dueDate: ck.dueDate && ck.dueDate >= todaySP() ? ck.dueDate : addBusinessDays(todaySP(), 3), interest: ck.interest, fine: ck.fine });
        return c.json({ data: { url: `/pay/${ch.id}`, chargeId: ch.id }, error: null });
      } catch (e) {
        if (e instanceof HttpError) return fail(c, e.message);
        console.error('[pay/start]', e);
        return fail(c, 'Não foi possível gerar o pagamento agora. Tente de novo em instantes.');
      }
    });
  }

  async function renderHosted(c: Context, id: string) {
    const ck = await store.checkouts.get(id);
    if (!ck) return c.text('Pagamento não encontrado', 404);
    const flag = (k: string) => ['1', 'true'].includes(c.req.query(k) ?? '');
    return c.html(hostedCheckoutPage(await hostedState(ck, { skipCustomer: flag('skip_customer'), redeemed: flag('redeemed') }), d.baseUrl(), payBrandOf(await store.getMerchant(ck.merchantId))));
  }

  return { mount, mountHosted, renderHosted, onPaid };
}

/** soma n dias corridos a uma data YYYY-MM-DD */
function addDays(date: string, n: number) {
  const dt = new Date(`${date}T12:00:00-03:00`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
