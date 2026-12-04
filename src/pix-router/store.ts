import type postgres from 'postgres';
import type { Mode } from '../ids.js';
import type { PixRoute, PspAccount, RouterProvider } from './types.js';

/** Persistência do roteador: contas dos provedores por lojista (cifradas) e a rota de cada cobrança. Tabelas novas (sql/007). */
export interface RouterStore {
  getAccount(merchantId: string, mode: Mode, provider: RouterProvider): Promise<PspAccount | null>;
  listAccounts(merchantId: string, mode?: Mode): Promise<PspAccount[]>;
  putAccount(a: PspAccount): Promise<void>;
  deleteAccount(merchantId: string, mode: Mode, provider: RouterProvider): Promise<boolean>;
  saveRoute(r: PixRoute): Promise<void>;
  getRoute(chargeId: string): Promise<PixRoute | null>;
  updateRouteData(chargeId: string, data: Record<string, unknown>): Promise<PixRoute | null>;
}

export class MemoryRouterStore implements RouterStore {
  accounts = new Map<string, PspAccount>();
  routes = new Map<string, PixRoute>();
  private k = (m: string, mode: Mode, p: RouterProvider) => `${m}|${mode}|${p}`;
  async getAccount(m: string, mode: Mode, p: RouterProvider) { return this.accounts.get(this.k(m, mode, p)) ?? null; }
  async listAccounts(m: string, mode?: Mode) { return [...this.accounts.values()].filter(a => a.merchantId === m && (!mode || a.mode === mode)); }
  async putAccount(a: PspAccount) {
    const prev = this.accounts.get(this.k(a.merchantId, a.mode, a.provider));
    this.accounts.set(this.k(a.merchantId, a.mode, a.provider), { ...a, createdAt: prev?.createdAt ?? a.createdAt });
  }
  async deleteAccount(m: string, mode: Mode, p: RouterProvider) { return this.accounts.delete(this.k(m, mode, p)); }
  async saveRoute(r: PixRoute) { this.routes.set(r.chargeId, structuredClone(r)); }
  async getRoute(id: string) { const r = this.routes.get(id); return r ? structuredClone(r) : null; }
  async updateRouteData(id: string, data: Record<string, unknown>) {
    const r = this.routes.get(id);
    if (!r) return null;
    r.providerData = { ...(r.providerData ?? {}), ...data };
    r.updatedAt = new Date();
    return structuredClone(r);
  }
}

const toAccount = (r: any): PspAccount => ({
  merchantId: r.merchant_id, mode: r.mode, provider: r.provider, credentials: r.credentials, label: r.label ?? null,
  active: r.active, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
});
const toRoute = (r: any): PixRoute => ({
  chargeId: r.charge_id, merchantId: r.merchant_id, kind: r.kind, provider: r.provider, providerRef: r.provider_ref,
  paymentUrl: r.payment_url ?? null, reason: r.reason, attempts: r.attempts ?? [], providerData: r.provider_data ?? null,
  createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
});

export class PgRouterStore implements RouterStore {
  constructor(private sql: postgres.Sql) {}
  async getAccount(m: string, mode: Mode, p: RouterProvider) {
    const [r] = await this.sql`select * from sp_psp_accounts where merchant_id = ${m} and mode = ${mode} and provider = ${p}`;
    return r ? toAccount(r) : null;
  }
  async listAccounts(m: string, mode?: Mode) {
    const rows = mode
      ? await this.sql`select * from sp_psp_accounts where merchant_id = ${m} and mode = ${mode} order by provider`
      : await this.sql`select * from sp_psp_accounts where merchant_id = ${m} order by mode, provider`;
    return rows.map(toAccount);
  }
  async putAccount(a: PspAccount) {
    await this.sql`
      insert into sp_psp_accounts (merchant_id, mode, provider, credentials, label, active, created_at, updated_at)
      values (${a.merchantId}, ${a.mode}, ${a.provider}, ${a.credentials}, ${a.label}, ${a.active}, ${a.createdAt}, ${a.updatedAt})
      on conflict (merchant_id, mode, provider) do update
        set credentials = excluded.credentials, label = excluded.label, active = excluded.active, updated_at = excluded.updated_at`;
  }
  async deleteAccount(m: string, mode: Mode, p: RouterProvider) {
    const r = await this.sql`delete from sp_psp_accounts where merchant_id = ${m} and mode = ${mode} and provider = ${p}`;
    return r.count > 0;
  }
  async saveRoute(r: PixRoute) {
    await this.sql`
      insert into sp_pix_routes (charge_id, merchant_id, kind, provider, provider_ref, payment_url, reason, attempts, provider_data, created_at, updated_at)
      values (${r.chargeId}, ${r.merchantId}, ${r.kind}, ${r.provider}, ${r.providerRef}, ${r.paymentUrl}, ${r.reason},
              ${this.sql.json(r.attempts as any)}, ${r.providerData ? this.sql.json(r.providerData as any) : null}, ${r.createdAt}, ${r.updatedAt})`;
  }
  async getRoute(id: string) {
    const [r] = await this.sql`select * from sp_pix_routes where charge_id = ${id}`;
    return r ? toRoute(r) : null;
  }
  async updateRouteData(id: string, data: Record<string, unknown>) {
    const [r] = await this.sql`
      update sp_pix_routes set provider_data = coalesce(provider_data, '{}'::jsonb) || ${this.sql.json(data as any)}, updated_at = now()
      where charge_id = ${id} returning *`;
    return r ? toRoute(r) : null;
  }
}
