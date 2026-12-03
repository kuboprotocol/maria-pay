import postgres from 'postgres';
import type { ChargeKind } from './fees.js';
import type { Mode } from './ids.js';

export type ChargeStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED' | 'REFUNDED';
/** De onde veio a cobrança: API v1, checkout hospedado (v2), link de pagamento (v2) ou checkout transparente (v2) */
export type ChargeOrigin = 'v1' | 'checkout' | 'link' | 'transparent';

export interface Customer { name?: string; email?: string; taxId?: string; cellphone?: string }

export interface BoletoMeta {
  providerChargeId: string;
  barcode: string;
  digitableLine: string;
  dueDate: string;
  pdfUrl: string | null;
  installment: number | null;   // nº da parcela (carnê)
  installments: number | null;  // total de parcelas
  carnetId: string | null;
}

export interface Charge {
  id: string;
  merchantId: string;
  mode: Mode;
  kind: ChargeKind;
  provider: string;
  txid: string;
  amount: number; // centavos
  fee: number;    // centavos, cobrada só se pago
  description: string | null;
  status: ChargeStatus;
  brCode: string; // Pix copia e cola ('' se boleto sem Pix)
  boleto: BoletoMeta | null;
  customer: Customer | null;
  metadata: Record<string, unknown> | null;
  endToEndId: string | null;
  expiresAt: Date;
  paidAt: Date | null;
  createdAt: Date;
  // ---- v2 (opcionais; cobranças v1 ficam com os padrões) ----
  origin?: ChargeOrigin;
  checkoutId?: string | null;
  externalId?: string | null;
  customerId?: string | null;
  coupon?: string | null;
  discount?: number;
  utm?: Utm | null;
  extra?: Record<string, unknown> | null;
  refund?: RefundInfo | null;
  updatedAt?: Date;
}

export interface Utm { source?: string | null; medium?: string | null; campaign?: string | null; term?: string | null; content?: string | null; src?: string | null; sck?: string | null }
/** feeReturned: se a taxa da venda voltou ao lojista neste reembolso (REFUND_RETURNS_FEE na hora do reembolso) */
export interface RefundInfo { id: string; status: string; amount: number; reason: string | null; providerId?: string | null; feeReturned?: boolean; createdAt: string }

/** Webhook cadastrado pela v2 (POST /v2/webhooks/create). id: webh_dev_... (teste) ou webh_prod_... (produção) */
export interface WebhookRecord {
  id: string; merchantId: string; mode: Mode; name: string; endpoint: string; secret: string; events: string[];
  disabledAt: Date | null; deletedAt: Date | null; createdAt: Date; updatedAt: Date;
}

export type ProductCycle = 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUALLY' | 'ANNUALLY';
export interface Product {
  id: string; merchantId: string; mode: Mode; externalId: string; name: string; description: string | null;
  price: number; currency: string; imageUrl: string | null; fileUrl: string | null; cycle: ProductCycle | null;
  trialDays: number | null; status: 'ACTIVE' | 'ARCHIVED'; createdAt: Date; updatedAt: Date;
}

export interface Address { zipCode: string; street: string; number: string; neighborhood: string; city: string; state: string; complement?: string }
export interface CustomerRecord {
  id: string; merchantId: string; mode: Mode; name: string | null; email: string | null; taxId: string | null;
  cellphone: string | null; zipCode: string | null; address: Address | null; metadata: Record<string, string> | null;
  deletedAt: Date | null; createdAt: Date; updatedAt: Date;
}

export interface Coupon {
  id: string; merchantId: string; mode: Mode; code: string; notes: string | null; maxRedeems: number; redeemsCount: number;
  discountKind: 'PERCENTAGE' | 'FIXED'; discount: number; startsAt: Date | null; expiresAt: Date | null;
  status: 'ACTIVE' | 'DISABLED'; createdAt: Date; updatedAt: Date;
}

export interface CheckoutItem { id: string; quantity: number; name: string; price: number }
export interface Checkout {
  id: string; merchantId: string; mode: Mode; frequency: 'ONE_TIME' | 'MULTIPLE_PAYMENTS'; externalId: string | null;
  items: CheckoutItem[]; amount: number; paidAmount: number | null; methods: string[]; coupons: string[];
  status: string; customerId: string | null; returnUrl: string | null; completionUrl: string | null; dueDate: string | null;
  interest: { value: number } | null; fine: { value: number; type: 'PERCENTAGE' | 'FIXED' } | null;
  metadata: Record<string, unknown> | null; createdAt: Date; updatedAt: Date;
}

// ---------- Repositório genérico (listas com cursor e filtro de data) ----------
export interface Page { limit: number; after?: string; before?: string; startDate?: string; endDate?: string }
export interface Paged<T> { items: T[]; hasMore: boolean; next: string | null; before: string | null }
/** Filtro por igualdade. undefined = ignora; null = "é nulo". */
export type Where<T> = { [K in keyof T]?: T[K] | null };

export interface Repo<T extends { id: string }> {
  insert(row: T): Promise<void>;
  get(id: string): Promise<T | null>;
  findOne(where: Where<T>): Promise<T | null>;
  list(where: Where<T>, page: Page): Promise<Paged<T>>;
  update(id: string, patch: Partial<T>): Promise<T>;
  remove(id: string): Promise<void>;
}

const dayStart = (d: string) => new Date(`${d}T00:00:00-03:00`);
const dayEnd = (d: string) => new Date(dayStart(d).getTime() + 86_400_000);

function paginate<T extends { id: string }>(rows: T[], page: Page): Paged<T> {
  const more = rows.length > page.limit;
  const items = rows.slice(0, page.limit);
  if (page.before) items.reverse();
  return {
    items,
    hasMore: page.before ? true : more,
    next: (page.before || more) && items.length ? items[items.length - 1].id : null,
    before: (page.after || (page.before && more)) && items.length ? items[0].id : null,
  };
}

export class MemoryRepo<T extends { id: string; createdAt: Date }> implements Repo<T> {
  constructor(public rows = new Map<string, T>()) {}
  private match(r: T, w: Where<T>) {
    return Object.entries(w).every(([k, v]) => v === undefined || (v === null ? (r as any)[k] == null : (r as any)[k] === v));
  }
  async insert(row: T) { this.rows.set(row.id, structuredClone(row)); }
  async get(id: string) { const r = this.rows.get(id); return r ? structuredClone(r) : null; }
  async findOne(w: Where<T>) {
    const all = [...this.rows.values()].filter(r => this.match(r, w)).sort((a, b) => +b.createdAt - +a.createdAt || (a.id < b.id ? 1 : -1));
    return all[0] ? structuredClone(all[0]) : null;
  }
  async list(w: Where<T>, page: Page) {
    const cmp = (a: T, b: T) => +a.createdAt - +b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    let all = [...this.rows.values()].filter(r => this.match(r, w));
    if (page.startDate) all = all.filter(r => r.createdAt >= dayStart(page.startDate!));
    if (page.endDate) all = all.filter(r => r.createdAt < dayEnd(page.endDate!));
    const cur = this.rows.get(page.after ?? page.before ?? '');
    if (page.after) all = cur ? all.filter(r => cmp(r, cur) < 0) : [];
    if (page.before) all = cur ? all.filter(r => cmp(r, cur) > 0) : [];
    all.sort((a, b) => (page.before ? cmp(a, b) : cmp(b, a)));
    return paginate(all.slice(0, page.limit + 1).map(r => structuredClone(r)), page);
  }
  async update(id: string, patch: Partial<T>) {
    const r = this.rows.get(id);
    if (!r) throw new Error(`registro ${id} não encontrado`);
    Object.assign(r, patch, 'updatedAt' in r ? { updatedAt: new Date() } : {});
    return structuredClone(r);
  }
  async remove(id: string) { this.rows.delete(id); }
}

interface PgSpec<T> { table: string; cols: Record<string, string>; json?: string[]; nums?: string[]; fromRow?: (r: any) => T }

export class PgRepo<T extends { id: string }> implements Repo<T> {
  constructor(private sql: postgres.Sql, private s: PgSpec<T>) {}
  private toRow(o: Record<string, unknown>) {
    const row: Record<string, any> = {};
    for (const [k, v] of Object.entries(o)) {
      const col = this.s.cols[k];
      if (!col || v === undefined) continue;
      row[col] = this.s.json?.includes(k) ? (v == null ? null : this.sql.json(v as any)) : v;
    }
    return row;
  }
  private fromRow(r: any): T {
    if (this.s.fromRow) return this.s.fromRow(r);
    const o: any = {};
    for (const [k, col] of Object.entries(this.s.cols)) {
      let v = r[col];
      if (v != null && this.s.nums?.includes(k)) v = Number(v);
      o[k] = v ?? null;
    }
    return o;
  }
  private conds(w: Record<string, unknown>) {
    const sql = this.sql;
    return Object.entries(w).filter(([, v]) => v !== undefined).map(([k, v]) => {
      const col = this.s.cols[k];
      if (!col) throw new Error(`filtro desconhecido: ${k}`);
      return v === null ? sql`${sql(col)} is null` : sql`${sql(col)} = ${v as any}`;
    });
  }
  private and(cs: any[]) { return cs.reduce((a, c) => this.sql`${a} and ${c}`, this.sql`true`); }
  async insert(o: T) { await this.sql`insert into ${this.sql(this.s.table)} ${this.sql(this.toRow(o as any))}`; }
  async get(id: string) {
    const [r] = await this.sql`select * from ${this.sql(this.s.table)} where id = ${id}`;
    return r ? this.fromRow(r) : null;
  }
  async findOne(w: Where<T>) {
    const [r] = await this.sql`select * from ${this.sql(this.s.table)} where ${this.and(this.conds(w))} order by created_at desc, id desc limit 1`;
    return r ? this.fromRow(r) : null;
  }
  async list(w: Where<T>, page: Page) {
    const sql = this.sql, t = sql(this.s.table);
    const cs = this.conds(w);
    if (page.startDate) cs.push(sql`created_at >= ${dayStart(page.startDate)}`);
    if (page.endDate) cs.push(sql`created_at < ${dayEnd(page.endDate)}`);
    if (page.after) cs.push(sql`(created_at, id) < (select created_at, id from ${t} where id = ${page.after})`);
    if (page.before) cs.push(sql`(created_at, id) > (select created_at, id from ${t} where id = ${page.before})`);
    const rows = page.before
      ? await sql`select * from ${t} where ${this.and(cs)} order by created_at asc, id asc limit ${page.limit + 1}`
      : await sql`select * from ${t} where ${this.and(cs)} order by created_at desc, id desc limit ${page.limit + 1}`;
    return paginate(rows.map(r => this.fromRow(r)), page);
  }
  async update(id: string, patch: Partial<T>) {
    const row = this.toRow({ ...patch, id: undefined, updatedAt: undefined, createdAt: undefined } as any);
    if (!Object.keys(row).length) return (await this.get(id))!;
    const [r] = await this.sql`update ${this.sql(this.s.table)} set ${this.sql(row)}, updated_at = now() where id = ${id} returning *`;
    if (!r) throw new Error(`registro ${id} não encontrado`);
    return this.fromRow(r);
  }
  async remove(id: string) { await this.sql`delete from ${this.sql(this.s.table)} where id = ${id}`; }
}

/** Marca branca: o pagador vê só name/logoUrl do lojista nas páginas /pay/* (sem a marca da plataforma). */
export interface MerchantBrand { whiteLabel: boolean; name: string | null; logoUrl: string | null }
/**
 * Lojista = caixinha. accountId: a conta dona (até 10 caixinhas por conta). Ausente na criação = conta nova só dela
 * (acc_ + o mesmo sufixo do id). null só em lojista criado antes da migração 008 por uma versão antiga.
 */
export interface Merchant { id: string; name: string; webhookUrl: string | null; webhookSecret: string | null; brand?: MerchantBrand; accountId?: string | null; createdAt?: Date }

/** Conta dona das caixinhas (ex.: Vertal Company). */
export interface Account { id: string; name: string; taxId: string | null; createdAt: Date }
/** Limite de caixinhas por conta (o banco também garante, na migração 008). */
export const MAX_CAIXINHAS = 10;
/** Movimento entre duas caixinhas da mesma conta. Imutável: para desfazer, outro movimento de volta. */
export interface CaixinhaTransfer {
  id: string; accountId: string; mode: Mode; fromMerchantId: string; toMerchantId: string; amount: number;
  note: string | null; createdBy: string | null; createdAt: Date;
}
/** Erro com code para a API traduzir: 'limite' (10 caixinhas) ou 'saldo' (saldo insuficiente para mover). */
export class CaixinhaError extends Error { constructor(public code: 'limite' | 'saldo' | 'conta', msg: string) { super(msg); } }
/** id da conta própria de um lojista sem conta: acc_ + o mesmo sufixo (igual ao preenchimento da migração 008) */
export const ownAccountId = (merchantId: string) => `acc_${merchantId.slice(merchantId.indexOf('_') + 1)}`;
/** Cobrança paga numa caixinha (avisos do app: "Entrou R$ X na caixinha ...") */
export interface PaidNews { chargeId: string; merchantId: string; amount: number; kind: string; paidAt: Date; description: string | null }
/** permissions: null = todas (chaves antigas) */
export interface ApiKeyRecord { id: string; merchantId: string; mode: Mode; permissions?: string[] | null }
/** Chave como aparece no app do lojista (nunca a chave em si: só o prefixo) */
export interface ApiKeyInfo {
  id: string; mode: Mode; prefix: string; label: string | null; permissions: string[] | null;
  createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null;
}
/** Acesso ao app do lojista (/app) */
export interface MerchantUser {
  id: string; merchantId: string; email: string;
  /** null = conta criada por Entrar com Google/GitMoon, sem senha */
  passwordHash: string | null;
  /** null = ainda não informado (contas criadas por Google/GitMoon); obrigatório antes das chaves de produção */
  taxId: string | null;
  createdAt: Date; lastLoginAt: Date | null;
}
/** Login externo (Google, GitMoon) ligado a um usuário do app: provedor + sub do id_token */
export interface MerchantIdentity { id: string; userId: string; provider: string; subject: string; email: string | null; createdAt: Date; lastLoginAt: Date | null }
/** Entrega da sessão para o app Android: o login acontece no navegador do sistema e volta ao app com um código de uso único */
export interface OAuthHandoff { id: string; userId: string; merchantId: string; challenge: string; expiresAt: Date }
/** Sessão do app. id = sha256 do token que vai no cookie. */
export interface AppSession { id: string; userId: string; merchantId: string; mode: Mode; csrf: string; userAgent: string | null; expiresAt: Date; createdAt: Date }
export interface PixKey { id: string; merchantId: string; mode: Mode; key: string; type: string; createdAt: Date }
/**
 * Saldo do lojista: gross = tudo que foi pago (inclui o que depois foi reembolsado), fees = taxas cobradas
 * (a taxa da venda reembolsada continua cobrada, salvo refund.feeReturned), refunded = valor devolvido aos clientes.
 * net = gross - fees - refunded é o saldo disponível, de onde sai cada reembolso.
 */
export interface Summary {
  paidCount: number; gross: number; fees: number; refundedCount: number; refunded: number; net: number; pendingCount: number; pendingAmount: number;
  /** movido de outras caixinhas para esta / desta para outras (net já considera os dois) */
  transfersIn?: number; transfersOut?: number;
}

export interface ListFilter { kind?: ChargeKind; carnetId?: string; limit: number }

export interface Store {
  findApiKey(hash: string): Promise<ApiKeyRecord | null>;
  createMerchant(m: Merchant): Promise<void>;
  createApiKey(k: ApiKeyRecord & { hash: string; prefix: string; label?: string | null }): Promise<void>;
  // ---- app do lojista ----
  listApiKeys(merchantId: string): Promise<ApiKeyInfo[]>;
  /** revoga uma chave do lojista; false se não existe ou já estava revogada */
  revokeApiKey(merchantId: string, id: string): Promise<boolean>;
  createUser(u: MerchantUser): Promise<void>;
  findUserByEmail(email: string): Promise<MerchantUser | null>;
  getUser(id: string): Promise<MerchantUser | null>;
  touchUserLogin(id: string): Promise<void>;
  createSession(s: AppSession): Promise<void>;
  /** sessão válida (não expirada) */
  getSession(id: string): Promise<AppSession | null>;
  deleteSession(id: string): Promise<void>;
  updateUserTaxId(userId: string, taxId: string): Promise<void>;
  // ---- Entrar com Google / GitMoon ----
  findIdentity(provider: string, subject: string): Promise<MerchantIdentity | null>;
  listIdentities(userId: string): Promise<MerchantIdentity[]>;
  /** lança erro com code 23505 se o provedor+sub já estiver ligado a alguém */
  createIdentity(i: MerchantIdentity): Promise<void>;
  touchIdentity(id: string): Promise<void>;
  createHandoff(h: OAuthHandoff): Promise<void>;
  /** marca como usado e devolve; null se não existe, já foi usado ou venceu */
  consumeHandoff(id: string): Promise<OAuthHandoff | null>;
  getMerchant(id: string): Promise<Merchant | null>;
  updateMerchantWebhook(id: string, url: string | null, secret: string): Promise<void>;
  updateMerchantName(id: string, name: string): Promise<void>;
  updateMerchantBrand(id: string, brand: MerchantBrand): Promise<void>;
  createCharge(c: Charge): Promise<void>;
  getCharge(id: string, merchantId: string): Promise<Charge | null>;
  getChargePublic(id: string): Promise<Charge | null>;
  getChargeByTxid(txid: string): Promise<Charge | null>;
  getChargeByProviderId(providerChargeId: string): Promise<Charge | null>;
  listCharges(merchantId: string, mode: Mode, f: ListFilter): Promise<Charge[]>;
  updateCharge(id: string, patch: Partial<Pick<Charge, 'status' | 'paidAt' | 'endToEndId' | 'refund' | 'customerId' | 'boleto' | 'brCode'>>): Promise<Charge>;
  createPixKey(k: PixKey): Promise<void>;
  listPixKeys(merchantId: string, mode: Mode): Promise<PixKey[]>;
  summary(merchantId: string, mode: Mode): Promise<Summary>;
  // ---- caixinhas ----
  getAccount(id: string): Promise<Account | null>;
  createAccount(a: Account): Promise<void>;
  /** conta do lojista; cria a conta própria (acc_...) se ele ainda não tiver (lojista de antes da 008) */
  ensureAccount(merchantId: string): Promise<string>;
  /** caixinhas da conta, da mais antiga para a mais nova */
  listCaixinhas(accountId: string): Promise<Merchant[]>;
  /** põe um lojista existente numa conta. Lança CaixinhaError('limite') se a conta já tem 10. */
  moveMerchantToAccount(merchantId: string, accountId: string): Promise<void>;
  /** move saldo entre caixinhas da mesma conta, conferindo o saldo de origem de forma atômica */
  createTransfer(t: CaixinhaTransfer): Promise<CaixinhaTransfer>;
  listTransfers(merchantId: string, mode: Mode, limit: number): Promise<CaixinhaTransfer[]>;
  /** cobranças pagas nestas caixinhas depois de `since` (mais antigas primeiro) */
  listPaidSince(merchantIds: string[], mode: Mode, since: Date, limit: number): Promise<PaidNews[]>;
  /** troca a caixinha aberta na sessão do app */
  updateSessionMerchant(sessionId: string, merchantId: string): Promise<void>;
  // ---- v2 ----
  products: Repo<Product>;
  customers: Repo<CustomerRecord>;
  coupons: Repo<Coupon>;
  checkouts: Repo<Checkout>;
  /** consultas da v2 sobre sp_charges (filtros por origem, checkout, externalId, status) */
  chargeRepo: Repo<Charge>;
  webhooks: Repo<WebhookRecord>;
  /** soma 1 uso ao cupom (respeitando maxRedeems). false se o limite já foi atingido. */
  redeemCoupon(id: string): Promise<boolean>;
}

const summarize = (cs: Charge[], tin = 0, tout = 0): Summary => {
  const paid = cs.filter(c => c.status === 'PAID');
  const refundedCs = cs.filter(c => c.status === 'REFUNDED');
  const pend = cs.filter(c => c.status === 'PENDING');
  const gross = [...paid, ...refundedCs].reduce((s, c) => s + c.amount, 0);
  const fees = paid.reduce((s, c) => s + c.fee, 0) + refundedCs.reduce((s, c) => s + (c.refund?.feeReturned ? 0 : c.fee), 0);
  const refunded = refundedCs.reduce((s, c) => s + (c.refund?.amount ?? c.amount), 0);
  return {
    paidCount: paid.length, gross, fees, refundedCount: refundedCs.length, refunded, net: gross - fees - refunded + tin - tout,
    pendingCount: pend.length, pendingAmount: pend.reduce((s, c) => s + c.amount, 0), transfersIn: tin, transfersOut: tout,
  };
};

// ---------- Memória (dev / testes) ----------
export class MemoryStore implements Store {
  keys = new Map<string, ApiKeyRecord>();
  merchants = new Map<string, Merchant>();
  charges = new Map<string, Charge>();
  pixKeys: PixKey[] = [];

  products = new MemoryRepo<Product>();
  customers = new MemoryRepo<CustomerRecord>();
  coupons = new MemoryRepo<Coupon>();
  checkouts = new MemoryRepo<Checkout>();
  chargeRepo = new MemoryRepo<Charge>(this.charges);
  webhooks = new MemoryRepo<WebhookRecord>();

  async findApiKey(h: string) { return this.keys.get(h) ?? null; }
  accounts = new Map<string, Account>();
  transfers: CaixinhaTransfer[] = [];
  async createMerchant(m: Merchant) {
    let accountId = m.accountId;
    if (accountId === undefined) {
      accountId = ownAccountId(m.id);
      if (!this.accounts.has(accountId)) this.accounts.set(accountId, { id: accountId, name: m.name, taxId: null, createdAt: new Date() });
    } else if (accountId && (await this.listCaixinhas(accountId)).length >= MAX_CAIXINHAS) {
      throw new CaixinhaError('limite', `limite de ${MAX_CAIXINHAS} caixinhas por conta`);
    }
    this.merchants.set(m.id, { ...m, accountId, createdAt: m.createdAt ?? new Date() });
  }
  async getAccount(id: string) { const a = this.accounts.get(id); return a ? { ...a } : null; }
  async createAccount(a: Account) { this.accounts.set(a.id, { ...a }); }
  async ensureAccount(merchantId: string) {
    const m = this.merchants.get(merchantId);
    if (!m) throw new CaixinhaError('conta', 'lojista não encontrado');
    if (m.accountId) return m.accountId;
    const id = ownAccountId(merchantId);
    if (!this.accounts.has(id)) this.accounts.set(id, { id, name: m.name, taxId: null, createdAt: new Date() });
    m.accountId = id;
    return id;
  }
  async listCaixinhas(accountId: string) {
    return [...this.merchants.values()].filter(m => m.accountId === accountId)
      .sort((a, b) => +(a.createdAt ?? 0) - +(b.createdAt ?? 0) || (a.id < b.id ? -1 : 1)).map(m => ({ ...m }));
  }
  async moveMerchantToAccount(merchantId: string, accountId: string) {
    const m = this.merchants.get(merchantId);
    if (!m || !this.accounts.has(accountId)) throw new CaixinhaError('conta', 'lojista ou conta não encontrados');
    if (m.accountId === accountId) return;
    if ((await this.listCaixinhas(accountId)).length >= MAX_CAIXINHAS) throw new CaixinhaError('limite', `limite de ${MAX_CAIXINHAS} caixinhas por conta`);
    m.accountId = accountId;
  }
  async createTransfer(t: CaixinhaTransfer) {
    const s = await this.summary(t.fromMerchantId, t.mode);
    if (s.net < t.amount) throw new CaixinhaError('saldo', 'saldo insuficiente na caixinha de origem');
    this.transfers.push({ ...t });
    return { ...t };
  }
  async listTransfers(merchantId: string, mode: Mode, limit: number) {
    return this.transfers.filter(t => t.mode === mode && (t.fromMerchantId === merchantId || t.toMerchantId === merchantId))
      .sort((a, b) => +b.createdAt - +a.createdAt).slice(0, limit).map(t => ({ ...t }));
  }
  async listPaidSince(ids: string[], mode: Mode, since: Date, limit: number) {
    return [...this.charges.values()]
      .filter(c => ids.includes(c.merchantId) && c.mode === mode && c.paidAt && c.paidAt > since && (c.status === 'PAID' || c.status === 'REFUNDED'))
      .sort((a, b) => +a.paidAt! - +b.paidAt!).slice(0, limit)
      .map(c => ({ chargeId: c.id, merchantId: c.merchantId, amount: c.amount, kind: c.kind, paidAt: new Date(c.paidAt!), description: c.description }));
  }
  async updateSessionMerchant(id: string, merchantId: string) { const s = this.sessions.get(id); if (s) s.merchantId = merchantId; }
  keyInfo = new Map<string, ApiKeyInfo & { merchantId: string; hash: string }>();
  users = new Map<string, MerchantUser>();
  sessions = new Map<string, AppSession>();
  async createApiKey(k: ApiKeyRecord & { hash: string; prefix: string; label?: string | null }) {
    this.keys.set(k.hash, { id: k.id, merchantId: k.merchantId, mode: k.mode, permissions: k.permissions ?? null });
    this.keyInfo.set(k.id, { id: k.id, merchantId: k.merchantId, hash: k.hash, mode: k.mode, prefix: k.prefix, label: k.label ?? null, permissions: k.permissions ?? null, createdAt: new Date(), lastUsedAt: null, revokedAt: null });
  }
  async listApiKeys(merchantId: string) {
    return [...this.keyInfo.values()].filter(k => k.merchantId === merchantId).sort((a, b) => +b.createdAt - +a.createdAt)
      .map(({ merchantId: _m, hash: _h, ...k }) => ({ ...k }));
  }
  async revokeApiKey(merchantId: string, id: string) {
    const k = this.keyInfo.get(id);
    if (!k || k.merchantId !== merchantId || k.revokedAt) return false;
    k.revokedAt = new Date(); this.keys.delete(k.hash);
    return true;
  }
  async createUser(u: MerchantUser) {
    if (await this.findUserByEmail(u.email)) throw Object.assign(new Error('duplicate key value'), { code: '23505' });
    this.users.set(u.id, { ...u });
  }
  async findUserByEmail(email: string) {
    for (const u of this.users.values()) if (u.email.toLowerCase() === email.toLowerCase()) return { ...u };
    return null;
  }
  async getUser(id: string) { const u = this.users.get(id); return u ? { ...u } : null; }
  async touchUserLogin(id: string) { const u = this.users.get(id); if (u) u.lastLoginAt = new Date(); }
  async createSession(s: AppSession) { this.sessions.set(s.id, { ...s }); }
  async getSession(id: string) { const s = this.sessions.get(id); return s && s.expiresAt > new Date() ? { ...s } : null; }
  async deleteSession(id: string) { this.sessions.delete(id); }
  async updateUserTaxId(userId: string, taxId: string) { const u = this.users.get(userId); if (u) u.taxId = taxId; }
  identities = new Map<string, MerchantIdentity>();
  handoffs = new Map<string, OAuthHandoff & { used: boolean }>();
  async findIdentity(provider: string, subject: string) {
    for (const i of this.identities.values()) if (i.provider === provider && i.subject === subject) return { ...i };
    return null;
  }
  async listIdentities(userId: string) { return [...this.identities.values()].filter(i => i.userId === userId).map(i => ({ ...i })); }
  async createIdentity(i: MerchantIdentity) {
    if (await this.findIdentity(i.provider, i.subject)) throw Object.assign(new Error('duplicate key value'), { code: '23505' });
    this.identities.set(i.id, { ...i });
  }
  async touchIdentity(id: string) { const i = this.identities.get(id); if (i) i.lastLoginAt = new Date(); }
  async createHandoff(h: OAuthHandoff) { this.handoffs.set(h.id, { ...h, used: false }); }
  async consumeHandoff(id: string) {
    const h = this.handoffs.get(id);
    if (!h || h.used || h.expiresAt <= new Date()) return null;
    h.used = true;
    const { used: _u, ...rest } = h;
    return rest;
  }
  async redeemCoupon(id: string) {
    const c = this.coupons.rows.get(id);
    if (!c || (c.maxRedeems !== -1 && c.redeemsCount >= c.maxRedeems)) return false;
    c.redeemsCount++; c.updatedAt = new Date();
    return true;
  }
  async getMerchant(id: string) { return this.merchants.get(id) ?? null; }
  async updateMerchantWebhook(id: string, url: string | null, secret: string) {
    const m = this.merchants.get(id); if (m) { m.webhookUrl = url; m.webhookSecret = secret; }
  }
  async updateMerchantName(id: string, name: string) { const m = this.merchants.get(id); if (m) m.name = name; }
  async updateMerchantBrand(id: string, brand: MerchantBrand) { const m = this.merchants.get(id); if (m) m.brand = { ...brand }; }
  async createCharge(c: Charge) { this.charges.set(c.id, structuredClone({ origin: 'v1' as const, discount: 0, updatedAt: c.createdAt, ...c })); }
  async getCharge(id: string, merchantId: string) {
    const c = this.charges.get(id); return c && c.merchantId === merchantId ? structuredClone(c) : null;
  }
  async getChargePublic(id: string) { const c = this.charges.get(id); return c ? structuredClone(c) : null; }
  async getChargeByTxid(txid: string) {
    for (const c of this.charges.values()) if (c.txid === txid) return structuredClone(c);
    return null;
  }
  async getChargeByProviderId(pid: string) {
    for (const c of this.charges.values()) if (c.boleto?.providerChargeId === pid) return structuredClone(c);
    return null;
  }
  async listCharges(merchantId: string, mode: Mode, f: ListFilter) {
    return [...this.charges.values()]
      .filter(c => c.merchantId === merchantId && c.mode === mode && (!f.kind || c.kind === f.kind) && (!f.carnetId || c.boleto?.carnetId === f.carnetId))
      .sort((a, b) => +b.createdAt - +a.createdAt || (a.boleto?.installment ?? 0) - (b.boleto?.installment ?? 0))
      .slice(0, f.limit).map(c => structuredClone(c));
  }
  async updateCharge(id: string, patch: Partial<Charge>) {
    const c = this.charges.get(id)!; Object.assign(c, patch, { updatedAt: new Date() }); return structuredClone(c);
  }
  async createPixKey(k: PixKey) { this.pixKeys.push({ ...k }); }
  async listPixKeys(merchantId: string, mode: Mode) {
    return this.pixKeys.filter(k => k.merchantId === merchantId && k.mode === mode).sort((a, b) => +b.createdAt - +a.createdAt);
  }
  async summary(merchantId: string, mode: Mode) {
    const ts = this.transfers.filter(t => t.mode === mode);
    const tin = ts.filter(t => t.toMerchantId === merchantId).reduce((s, t) => s + t.amount, 0);
    const tout = ts.filter(t => t.fromMerchantId === merchantId).reduce((s, t) => s + t.amount, 0);
    return summarize([...this.charges.values()].filter(c => c.merchantId === merchantId && c.mode === mode), tin, tout);
  }
}

// ---------- Postgres (Supabase) ----------
const toCharge = (r: any): Charge => ({
  id: r.id, merchantId: r.merchant_id, mode: r.mode, kind: r.kind, provider: r.provider, txid: r.txid,
  amount: Number(r.amount), fee: Number(r.fee), description: r.description, status: r.status, brCode: r.br_code,
  boleto: r.boleto, customer: r.customer, metadata: r.metadata, endToEndId: r.end_to_end_id,
  expiresAt: new Date(r.expires_at), paidAt: r.paid_at ? new Date(r.paid_at) : null, createdAt: new Date(r.created_at),
  origin: r.origin ?? 'v1', checkoutId: r.checkout_id ?? null, externalId: r.external_id ?? null, customerId: r.customer_id ?? null,
  coupon: r.coupon ?? null, discount: Number(r.discount ?? 0), utm: r.utm ?? null, extra: r.extra ?? null, refund: r.refund ?? null,
  updatedAt: r.updated_at ? new Date(r.updated_at) : new Date(r.created_at),
});

const camelToSnake = (k: string) => k.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
const colsOf = (keys: string[]) => Object.fromEntries(keys.map(k => [k, camelToSnake(k)]));
const toDates = <T>(o: any, keys: string[]): T => { for (const k of keys) if (o[k] != null) o[k] = new Date(o[k]); return o; };

const CHARGE_COLS = colsOf(['id', 'merchantId', 'mode', 'kind', 'provider', 'txid', 'amount', 'fee', 'description', 'status', 'brCode', 'boleto',
  'customer', 'metadata', 'endToEndId', 'expiresAt', 'paidAt', 'createdAt', 'origin', 'checkoutId', 'externalId', 'customerId', 'coupon',
  'discount', 'utm', 'extra', 'refund', 'updatedAt']);

/** Erro do limite de 10 (trigger da migração 008) vira CaixinhaError('limite'). */
function limitError(e: unknown) {
  const x = e as { code?: string; constraint_name?: string; message?: string };
  if (x?.code === '23514' && (x.constraint_name === 'sp_caixinhas_limit' || /limite de 10 caixinhas/.test(x.message ?? ''))) {
    return new CaixinhaError('limite', `limite de ${MAX_CAIXINHAS} caixinhas por conta`);
  }
  return e;
}

/** Saldo disponível (mesma conta do summary) dentro de uma transação. */
async function netOf(tx: postgres.TransactionSql, merchantId: string, mode: Mode) {
  const [r] = await tx`select
      coalesce(sum(amount) filter (where status in ('PAID','REFUNDED')), 0)
      - coalesce(sum(fee) filter (where status = 'PAID' or (status = 'REFUNDED' and coalesce((refund->>'feeReturned')::boolean, false) = false)), 0)
      - coalesce(sum(coalesce((refund->>'amount')::bigint, amount)) filter (where status = 'REFUNDED'), 0) as net
    from sp_charges where merchant_id = ${merchantId} and mode = ${mode}`;
  const [t] = await tx`select
      coalesce(sum(amount) filter (where to_merchant_id = ${merchantId}), 0) - coalesce(sum(amount) filter (where from_merchant_id = ${merchantId}), 0) as moved
    from sp_caixinha_transfers where mode = ${mode} and (from_merchant_id = ${merchantId} or to_merchant_id = ${merchantId})`;
  return Number(r.net) + Number(t.moved);
}

export class PgStore implements Store {
  sql: postgres.Sql;
  products: Repo<Product>;
  customers: Repo<CustomerRecord>;
  coupons: Repo<Coupon>;
  checkouts: Repo<Checkout>;
  chargeRepo: Repo<Charge>;
  webhooks: Repo<WebhookRecord>;
  constructor(url: string, opts: { max?: number } = {}) {
    this.sql = postgres(url, { max: opts.max ?? 10, onnotice: () => {} });
    const dated = (keys: string[]) => (r: any): any => toDates(Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v])), keys);
    const num = (keys: string[]) => (o: any) => { for (const k of keys) if (o[k] != null) o[k] = Number(o[k]); return o; };
    this.products = new PgRepo<Product>(this.sql, {
      table: 'sp_products',
      cols: colsOf(['id', 'merchantId', 'mode', 'externalId', 'name', 'description', 'price', 'currency', 'imageUrl', 'fileUrl', 'cycle', 'trialDays', 'status', 'createdAt', 'updatedAt']),
      fromRow: r => num(['price'])(dated(['createdAt', 'updatedAt'])(r)),
    });
    this.customers = new PgRepo<CustomerRecord>(this.sql, {
      table: 'sp_customers', json: ['address', 'metadata'],
      cols: colsOf(['id', 'merchantId', 'mode', 'name', 'email', 'taxId', 'cellphone', 'zipCode', 'address', 'metadata', 'deletedAt', 'createdAt', 'updatedAt']),
      fromRow: dated(['createdAt', 'updatedAt', 'deletedAt']),
    });
    this.coupons = new PgRepo<Coupon>(this.sql, {
      table: 'sp_coupons',
      cols: colsOf(['id', 'merchantId', 'mode', 'code', 'notes', 'maxRedeems', 'redeemsCount', 'discountKind', 'discount', 'startsAt', 'expiresAt', 'status', 'createdAt', 'updatedAt']),
      fromRow: r => num(['discount', 'maxRedeems', 'redeemsCount'])(dated(['startsAt', 'expiresAt', 'createdAt', 'updatedAt'])(r)),
    });
    this.checkouts = new PgRepo<Checkout>(this.sql, {
      table: 'sp_checkouts', json: ['items', 'methods', 'coupons', 'interest', 'fine', 'metadata'],
      cols: colsOf(['id', 'merchantId', 'mode', 'frequency', 'externalId', 'items', 'amount', 'paidAmount', 'methods', 'coupons', 'status', 'customerId',
        'returnUrl', 'completionUrl', 'dueDate', 'interest', 'fine', 'metadata', 'createdAt', 'updatedAt']),
      fromRow: r => num(['amount', 'paidAmount'])(dated(['createdAt', 'updatedAt'])(r)),
    });
    this.chargeRepo = new PgRepo<Charge>(this.sql, {
      table: 'sp_charges', cols: CHARGE_COLS, json: ['boleto', 'customer', 'metadata', 'utm', 'extra', 'refund'], fromRow: toCharge,
    });
    this.webhooks = new PgRepo<WebhookRecord>(this.sql, {
      table: 'sp_webhooks', json: ['events'],
      cols: colsOf(['id', 'merchantId', 'mode', 'name', 'endpoint', 'secret', 'events', 'disabledAt', 'deletedAt', 'createdAt', 'updatedAt']),
      fromRow: dated(['disabledAt', 'deletedAt', 'createdAt', 'updatedAt']),
    });
  }
  async redeemCoupon(id: string) {
    const r = await this.sql`update sp_coupons set redeems_count = redeems_count + 1, updated_at = now()
      where id = ${id} and (max_redeems = -1 or redeems_count < max_redeems) returning id`;
    return r.length > 0;
  }
  private j = (v: unknown) => (v == null ? null : this.sql.json(v as any));

  async findApiKey(hash: string) {
    const [r] = await this.sql`select id, merchant_id, mode, permissions from sp_api_keys where key_hash = ${hash} and revoked_at is null`;
    if (!r) return null;
    this.sql`update sp_api_keys set last_used_at = now() where id = ${r.id}`.catch(() => {});
    return { id: r.id, merchantId: r.merchant_id, mode: r.mode, permissions: r.permissions ?? null };
  }
  async createMerchant(m: Merchant) {
    try {
      await this.sql.begin(async tx => {
        let accountId = m.accountId;
        if (accountId === undefined) {
          accountId = ownAccountId(m.id);
          await tx`insert into sp_accounts (id, name) values (${accountId}, ${m.name}) on conflict (id) do nothing`;
        }
        await tx`insert into sp_merchants (id, name, webhook_url, webhook_secret, account_id) values (${m.id}, ${m.name}, ${m.webhookUrl}, ${m.webhookSecret}, ${accountId})`;
      });
    } catch (e) { throw limitError(e); }
  }
  private toAccount = (r: any): Account => ({ id: r.id, name: r.name, taxId: r.tax_id ?? null, createdAt: new Date(r.created_at) });
  async getAccount(id: string) {
    const [r] = await this.sql`select * from sp_accounts where id = ${id}`;
    return r ? this.toAccount(r) : null;
  }
  async createAccount(a: Account) {
    await this.sql`insert into sp_accounts (id, name, tax_id) values (${a.id}, ${a.name}, ${a.taxId})`;
  }
  async ensureAccount(merchantId: string) {
    const [r] = await this.sql`select account_id, name from sp_merchants where id = ${merchantId}`;
    if (!r) throw new CaixinhaError('conta', 'lojista não encontrado');
    if (r.account_id) return r.account_id as string;
    const id = ownAccountId(merchantId);
    await this.sql.begin(async tx => {
      await tx`insert into sp_accounts (id, name) values (${id}, ${r.name}) on conflict (id) do nothing`;
      await tx`update sp_merchants set account_id = ${id} where id = ${merchantId} and account_id is null`;
    });
    const [again] = await this.sql`select account_id from sp_merchants where id = ${merchantId}`;
    return again.account_id as string;
  }
  async listCaixinhas(accountId: string) {
    const rows = await this.sql`select * from sp_merchants where account_id = ${accountId} order by created_at asc, id asc limit ${MAX_CAIXINHAS + 5}`;
    return rows.map(r => this.toMerchant(r));
  }
  async moveMerchantToAccount(merchantId: string, accountId: string) {
    try {
      const r = await this.sql`update sp_merchants set account_id = ${accountId} where id = ${merchantId} returning id`;
      if (!r.length) throw new CaixinhaError('conta', 'lojista não encontrado');
    } catch (e) { throw limitError(e); }
  }
  private toTransfer = (r: any): CaixinhaTransfer => ({
    id: r.id, accountId: r.account_id, mode: r.mode, fromMerchantId: r.from_merchant_id, toMerchantId: r.to_merchant_id,
    amount: Number(r.amount), note: r.note ?? null, createdBy: r.created_by ?? null, createdAt: new Date(r.created_at),
  });
  async createTransfer(t: CaixinhaTransfer) {
    return this.sql.begin(async tx => {
      // trava a caixinha de origem neste ambiente até o fim da transação (dois movimentos ao mesmo tempo não furam o saldo)
      await tx`select pg_advisory_xact_lock(hashtext(${`caixinha:${t.fromMerchantId}:${t.mode}`}))`;
      const net = await netOf(tx, t.fromMerchantId, t.mode);
      if (net < t.amount) throw new CaixinhaError('saldo', 'saldo insuficiente na caixinha de origem');
      const [r] = await tx`insert into sp_caixinha_transfers (id, account_id, mode, from_merchant_id, to_merchant_id, amount, note, created_by)
        values (${t.id}, ${t.accountId}, ${t.mode}, ${t.fromMerchantId}, ${t.toMerchantId}, ${t.amount}, ${t.note}, ${t.createdBy}) returning *`;
      return this.toTransfer(r);
    }) as Promise<CaixinhaTransfer>;
  }
  async listTransfers(merchantId: string, mode: Mode, limit: number) {
    const rows = await this.sql`select * from sp_caixinha_transfers where mode = ${mode} and (from_merchant_id = ${merchantId} or to_merchant_id = ${merchantId})
      order by created_at desc, id desc limit ${limit}`;
    return rows.map(this.toTransfer);
  }
  async listPaidSince(ids: string[], mode: Mode, since: Date, limit: number) {
    if (!ids.length) return [];
    const rows = await this.sql`select id, merchant_id, amount, kind, paid_at, description from sp_charges
      where merchant_id in ${this.sql(ids)} and mode = ${mode} and status in ('PAID','REFUNDED') and paid_at > ${since}
      order by paid_at asc limit ${limit}`;
    return rows.map((r: any) => ({ chargeId: r.id, merchantId: r.merchant_id, amount: Number(r.amount), kind: r.kind, paidAt: new Date(r.paid_at), description: r.description ?? null }));
  }
  async updateSessionMerchant(id: string, merchantId: string) {
    await this.sql`update sp_app_sessions set merchant_id = ${merchantId} where id = ${id}`;
  }
  async createApiKey(k: ApiKeyRecord & { hash: string; prefix: string; label?: string | null }) {
    if (k.label) {
      await this.sql`insert into sp_api_keys (id, merchant_id, mode, key_hash, key_prefix, permissions, label)
        values (${k.id}, ${k.merchantId}, ${k.mode}, ${k.hash}, ${k.prefix}, ${k.permissions ?? null}, ${k.label})`;
      return;
    }
    await this.sql`insert into sp_api_keys (id, merchant_id, mode, key_hash, key_prefix, permissions)
      values (${k.id}, ${k.merchantId}, ${k.mode}, ${k.hash}, ${k.prefix}, ${k.permissions ?? null})`;
  }
  async listApiKeys(merchantId: string) {
    const rows = await this.sql`select id, mode, key_prefix, label, permissions, created_at, last_used_at, revoked_at
      from sp_api_keys where merchant_id = ${merchantId} order by created_at desc limit 200`;
    return rows.map((r: any) => ({
      id: r.id, mode: r.mode, prefix: r.key_prefix, label: r.label ?? null, permissions: r.permissions ?? null,
      createdAt: new Date(r.created_at), lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null, revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
    }));
  }
  async revokeApiKey(merchantId: string, id: string) {
    const r = await this.sql`update sp_api_keys set revoked_at = now() where id = ${id} and merchant_id = ${merchantId} and revoked_at is null returning id`;
    return r.length > 0;
  }
  private toUser = (r: any): MerchantUser => ({
    id: r.id, merchantId: r.merchant_id, email: r.email, passwordHash: r.password_hash, taxId: r.tax_id,
    createdAt: new Date(r.created_at), lastLoginAt: r.last_login_at ? new Date(r.last_login_at) : null,
  });
  async createUser(u: MerchantUser) {
    await this.sql`insert into sp_merchant_users (id, merchant_id, email, password_hash, tax_id)
      values (${u.id}, ${u.merchantId}, ${u.email.toLowerCase()}, ${u.passwordHash}, ${u.taxId})`;
  }
  async findUserByEmail(email: string) {
    const [r] = await this.sql`select * from sp_merchant_users where lower(email) = ${email.toLowerCase()}`;
    return r ? this.toUser(r) : null;
  }
  async getUser(id: string) {
    const [r] = await this.sql`select * from sp_merchant_users where id = ${id}`;
    return r ? this.toUser(r) : null;
  }
  async touchUserLogin(id: string) { await this.sql`update sp_merchant_users set last_login_at = now() where id = ${id}`; }
  async createSession(s: AppSession) {
    await this.sql`insert into sp_app_sessions (id, user_id, merchant_id, mode, csrf, user_agent, expires_at)
      values (${s.id}, ${s.userId}, ${s.merchantId}, ${s.mode}, ${s.csrf}, ${s.userAgent}, ${s.expiresAt})`;
    // limpeza oportunista das sessões vencidas
    this.sql`delete from sp_app_sessions where expires_at < now()`.catch(() => {});
  }
  async getSession(id: string) {
    const [r] = await this.sql`select * from sp_app_sessions where id = ${id} and expires_at > now()`;
    return r ? {
      id: r.id, userId: r.user_id, merchantId: r.merchant_id, mode: r.mode, csrf: r.csrf, userAgent: r.user_agent ?? null,
      expiresAt: new Date(r.expires_at), createdAt: new Date(r.created_at),
    } : null;
  }
  async deleteSession(id: string) { await this.sql`delete from sp_app_sessions where id = ${id}`; }
  async updateUserTaxId(userId: string, taxId: string) { await this.sql`update sp_merchant_users set tax_id = ${taxId} where id = ${userId}`; }
  private toIdentity = (r: any): MerchantIdentity => ({
    id: r.id, userId: r.user_id, provider: r.provider, subject: r.subject, email: r.email ?? null,
    createdAt: new Date(r.created_at), lastLoginAt: r.last_login_at ? new Date(r.last_login_at) : null,
  });
  async findIdentity(provider: string, subject: string) {
    const [r] = await this.sql`select * from sp_merchant_identities where provider = ${provider} and subject = ${subject}`;
    return r ? this.toIdentity(r) : null;
  }
  async listIdentities(userId: string) {
    return (await this.sql`select * from sp_merchant_identities where user_id = ${userId} order by created_at`).map(this.toIdentity);
  }
  async createIdentity(i: MerchantIdentity) {
    await this.sql`insert into sp_merchant_identities (id, user_id, provider, subject, email)
      values (${i.id}, ${i.userId}, ${i.provider}, ${i.subject}, ${i.email})`;
  }
  async touchIdentity(id: string) { await this.sql`update sp_merchant_identities set last_login_at = now() where id = ${id}`; }
  async createHandoff(h: OAuthHandoff) {
    await this.sql`insert into sp_oauth_handoffs (id, user_id, merchant_id, challenge, expires_at)
      values (${h.id}, ${h.userId}, ${h.merchantId}, ${h.challenge}, ${h.expiresAt})`;
    this.sql`delete from sp_oauth_handoffs where expires_at < now() - interval '1 day'`.catch(() => {});
  }
  async consumeHandoff(id: string) {
    const [r] = await this.sql`update sp_oauth_handoffs set used_at = now()
      where id = ${id} and used_at is null and expires_at > now() returning *`;
    return r ? { id: r.id, userId: r.user_id, merchantId: r.merchant_id, challenge: r.challenge, expiresAt: new Date(r.expires_at) } : null;
  }
  private toMerchant = (r: any): Merchant => ({
    id: r.id, name: r.name, webhookUrl: r.webhook_url, webhookSecret: r.webhook_secret,
    brand: { whiteLabel: !!r.white_label, name: r.brand_name ?? null, logoUrl: r.brand_logo_url ?? null },
    accountId: r.account_id ?? null, createdAt: r.created_at ? new Date(r.created_at) : undefined,
  });
  async getMerchant(id: string) {
    const [r] = await this.sql`select * from sp_merchants where id = ${id}`;
    return r ? this.toMerchant(r) : null;
  }
  async updateMerchantWebhook(id: string, url: string | null, secret: string) {
    await this.sql`update sp_merchants set webhook_url = ${url}, webhook_secret = ${secret} where id = ${id}`;
  }
  async updateMerchantName(id: string, name: string) {
    await this.sql`update sp_merchants set name = ${name} where id = ${id}`;
  }
  async updateMerchantBrand(id: string, brand: MerchantBrand) {
    await this.sql`update sp_merchants set white_label = ${brand.whiteLabel}, brand_name = ${brand.name}, brand_logo_url = ${brand.logoUrl} where id = ${id}`;
  }
  async createCharge(c: Charge) {
    await this.sql`insert into sp_charges (id, merchant_id, mode, kind, provider, txid, amount, fee, description, status, br_code, boleto, customer, metadata, expires_at,
        origin, checkout_id, external_id, customer_id, coupon, discount, utm, extra)
      values (${c.id}, ${c.merchantId}, ${c.mode}, ${c.kind}, ${c.provider}, ${c.txid}, ${c.amount}, ${c.fee}, ${c.description}, ${c.status}, ${c.brCode},
              ${this.j(c.boleto)}, ${this.j(c.customer)}, ${this.j(c.metadata)}, ${c.expiresAt},
              ${c.origin ?? 'v1'}, ${c.checkoutId ?? null}, ${c.externalId ?? null}, ${c.customerId ?? null}, ${c.coupon ?? null}, ${c.discount ?? 0},
              ${this.j(c.utm ?? null)}, ${this.j(c.extra ?? null)})`;
  }
  async getCharge(id: string, merchantId: string) {
    const [r] = await this.sql`select * from sp_charges where id = ${id} and merchant_id = ${merchantId}`;
    return r ? toCharge(r) : null;
  }
  async getChargePublic(id: string) {
    const [r] = await this.sql`select * from sp_charges where id = ${id}`;
    return r ? toCharge(r) : null;
  }
  async getChargeByTxid(txid: string) {
    const [r] = await this.sql`select * from sp_charges where txid = ${txid}`;
    return r ? toCharge(r) : null;
  }
  async getChargeByProviderId(pid: string) {
    const [r] = await this.sql`select * from sp_charges where boleto->>'providerChargeId' = ${pid}`;
    return r ? toCharge(r) : null;
  }
  async listCharges(merchantId: string, mode: Mode, f: ListFilter) {
    const rows = await this.sql`select * from sp_charges where merchant_id = ${merchantId} and mode = ${mode}
      ${f.kind ? this.sql`and kind = ${f.kind}` : this.sql``}
      ${f.carnetId ? this.sql`and boleto->>'carnetId' = ${f.carnetId}` : this.sql``}
      order by created_at desc, (boleto->>'installment')::int asc nulls first limit ${f.limit}`;
    return rows.map(toCharge);
  }
  async updateCharge(id: string, p: Partial<Charge>) {
    const [r] = await this.sql`update sp_charges set
        status = coalesce(${p.status ?? null}, status),
        paid_at = coalesce(${p.paidAt ?? null}, paid_at),
        end_to_end_id = coalesce(${p.endToEndId ?? null}, end_to_end_id),
        refund = coalesce(${this.j(p.refund ?? null)}, refund),
        customer_id = coalesce(${p.customerId ?? null}, customer_id),
        boleto = coalesce(${this.j(p.boleto ?? null)}, boleto),
        br_code = coalesce(${p.brCode ?? null}, br_code),
        updated_at = now()
      where id = ${id} returning *`;
    return toCharge(r);
  }
  async createPixKey(k: PixKey) {
    await this.sql`insert into sp_pix_keys (id, merchant_id, mode, key, type) values (${k.id}, ${k.merchantId}, ${k.mode}, ${k.key}, ${k.type})`;
  }
  async listPixKeys(merchantId: string, mode: Mode) {
    const rows = await this.sql`select * from sp_pix_keys where merchant_id = ${merchantId} and mode = ${mode} order by created_at desc`;
    return rows.map((r: any) => ({ id: r.id, merchantId: r.merchant_id, mode: r.mode, key: r.key, type: r.type, createdAt: new Date(r.created_at) }));
  }
  async summary(merchantId: string, mode: Mode) {
    const [t] = await this.sql`select
        coalesce(sum(amount) filter (where to_merchant_id = ${merchantId}), 0) as tin,
        coalesce(sum(amount) filter (where from_merchant_id = ${merchantId}), 0) as tout
      from sp_caixinha_transfers where mode = ${mode} and (from_merchant_id = ${merchantId} or to_merchant_id = ${merchantId})`;
    const tin = Number(t.tin), tout = Number(t.tout);
    const [r] = await this.sql`select
        count(*) filter (where status = 'PAID') as paid_count,
        coalesce(sum(amount) filter (where status in ('PAID','REFUNDED')), 0) as gross,
        coalesce(sum(fee) filter (where status = 'PAID' or (status = 'REFUNDED' and coalesce((refund->>'feeReturned')::boolean, false) = false)), 0) as fees,
        count(*) filter (where status = 'REFUNDED') as refunded_count,
        coalesce(sum(coalesce((refund->>'amount')::bigint, amount)) filter (where status = 'REFUNDED'), 0) as refunded,
        count(*) filter (where status = 'PENDING') as pending_count,
        coalesce(sum(amount) filter (where status = 'PENDING'), 0) as pending_amount
      from sp_charges where merchant_id = ${merchantId} and mode = ${mode}`;
    const gross = Number(r.gross), fees = Number(r.fees), refunded = Number(r.refunded);
    return {
      paidCount: Number(r.paid_count), gross, fees, refundedCount: Number(r.refunded_count), refunded, net: gross - fees - refunded + tin - tout,
      pendingCount: Number(r.pending_count), pendingAmount: Number(r.pending_amount), transfersIn: tin, transfersOut: tout,
    };
  }
}
