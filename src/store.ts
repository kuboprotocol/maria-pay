import postgres from 'postgres';
import type { ChargeKind } from './fees.js';
import type { Mode } from './ids.js';

export type ChargeStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED';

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
}

export interface Merchant { id: string; name: string; webhookUrl: string | null; webhookSecret: string | null }
export interface ApiKeyRecord { id: string; merchantId: string; mode: Mode }
export interface PixKey { id: string; merchantId: string; mode: Mode; key: string; type: string; createdAt: Date }
export interface Summary { paidCount: number; gross: number; fees: number; net: number; pendingCount: number; pendingAmount: number }

export interface ListFilter { kind?: ChargeKind; carnetId?: string; limit: number }

export interface Store {
  findApiKey(hash: string): Promise<ApiKeyRecord | null>;
  createMerchant(m: Merchant): Promise<void>;
  createApiKey(k: ApiKeyRecord & { hash: string; prefix: string }): Promise<void>;
  getMerchant(id: string): Promise<Merchant | null>;
  updateMerchantWebhook(id: string, url: string | null, secret: string): Promise<void>;
  updateMerchantName(id: string, name: string): Promise<void>;
  createCharge(c: Charge): Promise<void>;
  getCharge(id: string, merchantId: string): Promise<Charge | null>;
  getChargePublic(id: string): Promise<Charge | null>;
  getChargeByTxid(txid: string): Promise<Charge | null>;
  getChargeByProviderId(providerChargeId: string): Promise<Charge | null>;
  listCharges(merchantId: string, mode: Mode, f: ListFilter): Promise<Charge[]>;
  updateCharge(id: string, patch: Partial<Pick<Charge, 'status' | 'paidAt' | 'endToEndId'>>): Promise<Charge>;
  createPixKey(k: PixKey): Promise<void>;
  listPixKeys(merchantId: string, mode: Mode): Promise<PixKey[]>;
  summary(merchantId: string, mode: Mode): Promise<Summary>;
}

const summarize = (cs: Charge[]): Summary => {
  const paid = cs.filter(c => c.status === 'PAID');
  const pend = cs.filter(c => c.status === 'PENDING');
  const gross = paid.reduce((s, c) => s + c.amount, 0);
  const fees = paid.reduce((s, c) => s + c.fee, 0);
  return { paidCount: paid.length, gross, fees, net: gross - fees, pendingCount: pend.length, pendingAmount: pend.reduce((s, c) => s + c.amount, 0) };
};

// ---------- Memória (dev / testes) ----------
export class MemoryStore implements Store {
  keys = new Map<string, ApiKeyRecord>();
  merchants = new Map<string, Merchant>();
  charges = new Map<string, Charge>();
  pixKeys: PixKey[] = [];

  async findApiKey(h: string) { return this.keys.get(h) ?? null; }
  async createMerchant(m: Merchant) { this.merchants.set(m.id, { ...m }); }
  async createApiKey(k: ApiKeyRecord & { hash: string; prefix: string }) { this.keys.set(k.hash, { id: k.id, merchantId: k.merchantId, mode: k.mode }); }
  async getMerchant(id: string) { return this.merchants.get(id) ?? null; }
  async updateMerchantWebhook(id: string, url: string | null, secret: string) {
    const m = this.merchants.get(id); if (m) { m.webhookUrl = url; m.webhookSecret = secret; }
  }
  async updateMerchantName(id: string, name: string) { const m = this.merchants.get(id); if (m) m.name = name; }
  async createCharge(c: Charge) { this.charges.set(c.id, structuredClone(c)); }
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
    const c = this.charges.get(id)!; Object.assign(c, patch); return structuredClone(c);
  }
  async createPixKey(k: PixKey) { this.pixKeys.push({ ...k }); }
  async listPixKeys(merchantId: string, mode: Mode) {
    return this.pixKeys.filter(k => k.merchantId === merchantId && k.mode === mode).sort((a, b) => +b.createdAt - +a.createdAt);
  }
  async summary(merchantId: string, mode: Mode) {
    return summarize([...this.charges.values()].filter(c => c.merchantId === merchantId && c.mode === mode));
  }
}

// ---------- Postgres (Supabase) ----------
const toCharge = (r: any): Charge => ({
  id: r.id, merchantId: r.merchant_id, mode: r.mode, kind: r.kind, provider: r.provider, txid: r.txid,
  amount: Number(r.amount), fee: Number(r.fee), description: r.description, status: r.status, brCode: r.br_code,
  boleto: r.boleto, customer: r.customer, metadata: r.metadata, endToEndId: r.end_to_end_id,
  expiresAt: new Date(r.expires_at), paidAt: r.paid_at ? new Date(r.paid_at) : null, createdAt: new Date(r.created_at),
});

export class PgStore implements Store {
  sql: postgres.Sql;
  constructor(url: string) { this.sql = postgres(url, { max: 10, onnotice: () => {} }); }
  private j = (v: unknown) => (v == null ? null : this.sql.json(v as any));

  async findApiKey(hash: string) {
    const [r] = await this.sql`select id, merchant_id, mode from sp_api_keys where key_hash = ${hash} and revoked_at is null`;
    if (!r) return null;
    this.sql`update sp_api_keys set last_used_at = now() where id = ${r.id}`.catch(() => {});
    return { id: r.id, merchantId: r.merchant_id, mode: r.mode };
  }
  async createMerchant(m: Merchant) {
    await this.sql`insert into sp_merchants (id, name, webhook_url, webhook_secret) values (${m.id}, ${m.name}, ${m.webhookUrl}, ${m.webhookSecret})`;
  }
  async createApiKey(k: ApiKeyRecord & { hash: string; prefix: string }) {
    await this.sql`insert into sp_api_keys (id, merchant_id, mode, key_hash, key_prefix) values (${k.id}, ${k.merchantId}, ${k.mode}, ${k.hash}, ${k.prefix})`;
  }
  async getMerchant(id: string) {
    const [r] = await this.sql`select * from sp_merchants where id = ${id}`;
    return r ? { id: r.id, name: r.name, webhookUrl: r.webhook_url, webhookSecret: r.webhook_secret } : null;
  }
  async updateMerchantWebhook(id: string, url: string | null, secret: string) {
    await this.sql`update sp_merchants set webhook_url = ${url}, webhook_secret = ${secret} where id = ${id}`;
  }
  async updateMerchantName(id: string, name: string) {
    await this.sql`update sp_merchants set name = ${name} where id = ${id}`;
  }
  async createCharge(c: Charge) {
    await this.sql`insert into sp_charges (id, merchant_id, mode, kind, provider, txid, amount, fee, description, status, br_code, boleto, customer, metadata, expires_at)
      values (${c.id}, ${c.merchantId}, ${c.mode}, ${c.kind}, ${c.provider}, ${c.txid}, ${c.amount}, ${c.fee}, ${c.description}, ${c.status}, ${c.brCode},
              ${this.j(c.boleto)}, ${this.j(c.customer)}, ${this.j(c.metadata)}, ${c.expiresAt})`;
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
    const [r] = await this.sql`select
        count(*) filter (where status = 'PAID') as paid_count,
        coalesce(sum(amount) filter (where status = 'PAID'), 0) as gross,
        coalesce(sum(fee) filter (where status = 'PAID'), 0) as fees,
        count(*) filter (where status = 'PENDING') as pending_count,
        coalesce(sum(amount) filter (where status = 'PENDING'), 0) as pending_amount
      from sp_charges where merchant_id = ${merchantId} and mode = ${mode}`;
    const gross = Number(r.gross), fees = Number(r.fees);
    return { paidCount: Number(r.paid_count), gross, fees, net: gross - fees, pendingCount: Number(r.pending_count), pendingAmount: Number(r.pending_amount) };
  }
}
