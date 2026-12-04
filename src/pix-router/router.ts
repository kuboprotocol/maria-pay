import type { WooviEnv, WooviFetch } from '../providers/woovi.js';
import type { Mode } from '../ids.js';
import { open, seal } from './crypto.js';
import { infinitePayGateway, isValidHandle, normalizeHandle, type IpFetch } from './infinitepay.js';
import type { RouterStore } from './store.js';
import {
  ProviderError, ROUTER_PROVIDERS,
  type GatewayChargeInput, type GatewayChargeResult, type GatewayStatus, type InfinitePayCredentials, type PixAutomaticoInput,
  type PixAutomaticoResult, type PixGateway, type PixRoute, type ProviderCredentials, type RouteAttempt, type RouteNeeds,
  type RouterProvider, type WooviCredentials,
} from './types.js';
import { wooviGateway } from './woovi.js';

/**
 * Roteador Pix da Dona Maria Pay.
 *
 * Regras (decisão do Laércio, 2026-12-02):
 * 1. Pix comum (sem necessidade especial) → InfinitePay (Pix R$ 0), link hospedado.
 * 2. Precisa do QR/copia e cola dentro do nosso app com a nossa marca, de split ou de Pix Automático → Woovi.
 * 3. Falhou (timeout, rede, 5xx, 429, credencial recusada) → tenta o outro provedor, se ele atende às mesmas
 *    necessidades e o lojista tem conta nele. Split e Pix Automático não têm plano B (só a Woovi faz).
 *    QR dentro do app só cai para o link da InfinitePay se quem chamou aceitar (allowHostedFallback).
 * 4. Lojista sem nenhuma conta no roteador → null: a cobrança segue o caminho antigo, sem mudança.
 *
 * Cada lojista usa a PRÓPRIA conta (InfiniteTag / AppID Woovi) ou uma subconta Woovi. Nunca a conta da plataforma
 * recebendo por terceiros: ver docs/PIX-ROUTER.md (ponto jurídico).
 */

export interface PixRouterConfig {
  /** lojistas liberados: ['*'] = todos; [] = nenhum (o roteador só confirma cobranças que já criou) */
  merchantIds: string[];
  credentialsKey: Buffer;
  timeoutMs: number;
  failover: boolean;
  defaultProvider: RouterProvider;
  woovi: { env: WooviEnv; platformAppId?: string; fetch?: WooviFetch; baseUrl?: string };
  infinitepay?: { fetch?: IpFetch; baseUrl?: string };
}

export type PlanResult =
  | { ok: true; order: RouterProvider[]; reason: string; needs: RouteNeeds }
  | { ok: false; error: string }
  | null; // lojista sem contas no roteador e sem necessidade especial: caminho antigo

/** Escolha pura (sem rede): testável e usada pelo /admin/pix-router/.../plan. */
export function planRoute(needs: RouteNeeds, has: Set<RouterProvider>, opts: { defaultProvider: RouterProvider; failover: boolean; allowHostedFallback?: boolean }): PlanResult {
  const special = !!(needs.inAppQr || needs.split || needs.pixAutomatico);
  if (!has.size) return special ? { ok: false, error: 'Esta loja ainda não tem conta Woovi no roteador (necessária para QR no app, split ou Pix Automático)' } : null;
  if (special) {
    const why = [needs.pixAutomatico && 'Pix Automático', needs.split && 'split', needs.inAppQr && 'QR no app'].filter(Boolean).join(' + ');
    if (!has.has('woovi')) {
      if (!needs.split && !needs.pixAutomatico && needs.inAppQr && opts.allowHostedFallback && has.has('infinitepay')) {
        return { ok: true, order: ['infinitepay'], reason: 'QR no app pedido, loja sem Woovi: link hospedado InfinitePay (allowHostedFallback)', needs };
      }
      return { ok: false, error: `${why} exige conta Woovi da loja no roteador` };
    }
    const order: RouterProvider[] = ['woovi'];
    if (opts.failover && !needs.split && !needs.pixAutomatico && opts.allowHostedFallback && has.has('infinitepay')) order.push('infinitepay');
    return { ok: true, order, reason: `${why} → Woovi`, needs };
  }
  const first = has.has(opts.defaultProvider) ? opts.defaultProvider : ROUTER_PROVIDERS.find(p => has.has(p))!;
  const order: RouterProvider[] = [first];
  const other = ROUTER_PROVIDERS.find(p => p !== first && has.has(p));
  if (opts.failover && other) order.push(other);
  return { ok: true, order, reason: first === 'infinitepay' ? 'Pix comum → InfinitePay (Pix R$ 0)' : `Pix comum → ${first} (loja sem conta InfinitePay)`, needs };
}

async function withTimeout<T>(p: Promise<T>, ms: number, provider: RouterProvider): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new ProviderError(provider, `${provider}: sem resposta em ${ms} ms`, true)), ms); })]);
  } finally { if (t) clearTimeout(t); }
}

/** Confere credenciais antes de cifrar. Devolve a versão limpa + uma dica não secreta. */
export function validateCredentials(provider: RouterProvider, raw: unknown): { creds: ProviderCredentials; label: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (provider === 'infinitepay') {
    const handle = typeof o.handle === 'string' ? normalizeHandle(o.handle) : '';
    if (!isValidHandle(handle)) throw new Error('InfinitePay: informe handle (a InfiniteTag, sem o $)');
    const apiKey = typeof o.apiKey === 'string' && o.apiKey.trim() ? o.apiKey.trim() : undefined;
    if (apiKey && !/^inchk_[A-Za-z0-9_-]{8,}$/.test(apiKey)) throw new Error('InfinitePay: apiKey deve começar com inchk_');
    return { creds: { handle, ...(apiKey ? { apiKey } : {}) }, label: `$${handle.slice(0, 3)}***${apiKey ? ' + api key' : ' (sem api key)'}` };
  }
  if (typeof o.appId === 'string' && o.appId.trim()) return { creds: { appId: o.appId.trim() }, label: 'conta própria' };
  if (typeof o.subaccountPixKey === 'string' && o.subaccountPixKey.trim()) {
    const name = typeof o.subaccountName === 'string' ? o.subaccountName.slice(0, 120) : undefined;
    return { creds: { subaccountPixKey: o.subaccountPixKey.trim(), ...(name ? { subaccountName: name } : {}) }, label: 'subconta da plataforma' };
  }
  throw new Error('Woovi: informe appId (conta da loja) ou subaccountPixKey (subconta na conta da plataforma)');
}

export interface RoutedCharge extends GatewayChargeResult { reason: string; attempts: RouteAttempt[] }

export function createPixRouter(store: RouterStore, cfg: PixRouterConfig) {
  const allowed = (merchantId: string) => cfg.merchantIds.includes('*') || cfg.merchantIds.includes(merchantId);

  async function credsFor(merchantId: string, mode: Mode, provider: RouterProvider) {
    const a = await store.getAccount(merchantId, mode, provider);
    if (!a || !a.active) return null;
    return open<ProviderCredentials>(a.credentials, cfg.credentialsKey, merchantId, provider);
  }

  function gateway(provider: RouterProvider, creds: ProviderCredentials): PixGateway {
    return provider === 'infinitepay'
      ? infinitePayGateway(creds as InfinitePayCredentials, cfg.infinitepay)
      : wooviGateway(creds as WooviCredentials, cfg.woovi);
  }

  async function available(merchantId: string, mode: Mode) {
    const list = await store.listAccounts(merchantId, mode);
    return new Set(list.filter(a => a.active).map(a => a.provider));
  }

  return {
    allowed,

    async plan(merchantId: string, mode: Mode, needs: RouteNeeds, allowHostedFallback?: boolean) {
      return planRoute(needs, await available(merchantId, mode), { defaultProvider: cfg.defaultProvider, failover: cfg.failover, allowHostedFallback });
    },

    /**
     * Cria a cobrança no provedor certo. null = loja fora do roteador (caminho antigo).
     * Lança ProviderError (sem plano B / todos falharam) ou Error com mensagem para o lojista (needs impossível).
     */
    async createCharge(merchantId: string, mode: Mode, input: GatewayChargeInput, needs: RouteNeeds, allowHostedFallback?: boolean): Promise<RoutedCharge | null> {
      if (!allowed(merchantId)) return null;
      const plan = await this.plan(merchantId, mode, needs, allowHostedFallback);
      if (!plan) return null;
      if (!plan.ok) throw new RouteRefused(plan.error);
      const attempts: RouteAttempt[] = [];
      let last: ProviderError | null = null;
      for (const provider of plan.order) {
        const t0 = Date.now();
        try {
          const creds = await credsFor(merchantId, mode, provider);
          if (!creds) throw new ProviderError(provider, `${provider}: conta inativa`, true);
          const r = await withTimeout(gateway(provider, creds).createCharge(input), cfg.timeoutMs, provider);
          attempts.push({ provider, ok: true, ms: Date.now() - t0 });
          return { ...r, reason: attempts.length > 1 ? `${plan.reason}; failover para ${provider}` : plan.reason, attempts };
        } catch (e) {
          const err = e instanceof ProviderError ? e : new ProviderError(provider, (e as Error).message, true);
          attempts.push({ provider, ok: false, ms: Date.now() - t0, error: err.message.slice(0, 300) });
          console.warn(`[pix-router] ${merchantId} ${provider} falhou: ${err.message}`);
          last = err;
          if (!err.retryable) break; // dado ruim: o outro provedor recusaria igual
        }
      }
      throw Object.assign(last ?? new ProviderError(plan.order[0], 'nenhum provedor disponível', true), { attempts });
    },

    /** Pix Automático: só Woovi, sem plano B. */
    async createPixAutomatico(merchantId: string, mode: Mode, input: PixAutomaticoInput): Promise<PixAutomaticoResult & { reason: string }> {
      if (!allowed(merchantId)) throw new RouteRefused('Roteador Pix não liberado para esta loja');
      const plan = await this.plan(merchantId, mode, { pixAutomatico: true });
      if (!plan || !plan.ok) throw new RouteRefused(plan && !plan.ok ? plan.error : 'Pix Automático exige conta Woovi da loja no roteador');
      const creds = await credsFor(merchantId, mode, 'woovi');
      if (!creds) throw new RouteRefused('Conta Woovi da loja inativa');
      const r = await withTimeout(gateway('woovi', creds).createPixAutomatico!(input), cfg.timeoutMs, 'woovi');
      return { ...r, reason: plan.reason };
    },

    /**
     * Status real no provedor de uma cobrança roteada. undefined = não é do roteador (use o caminho antigo);
     * null = ainda não dá para confirmar. paid só é true se o valor original confere com a cobrança.
     */
    async statusFor(ch: { id: string; merchantId: string; mode: Mode; amount: number }): Promise<(GatewayStatus & { route: PixRoute }) | null | undefined> {
      const route = await store.getRoute(ch.id);
      if (!route) return undefined;
      const creds = await credsFor(route.merchantId, ch.mode, route.provider);
      if (!creds) return null;
      const st = await withTimeout(gateway(route.provider, creds).checkStatus(route), cfg.timeoutMs, route.provider);
      if (!st) return null;
      if (st.paid && st.amountCents != null && st.amountCents !== ch.amount) {
        console.error(`[pix-router] ${ch.id}: ${route.provider} diz pago, mas valor ${st.amountCents} ≠ ${ch.amount}; não dei baixa`);
        return { ...st, paid: false, route };
      }
      if (st.paid && st.paidAmountCents != null && st.paidAmountCents < ch.amount) {
        console.error(`[pix-router] ${ch.id}: pago a menos (${st.paidAmountCents} < ${ch.amount}); não dei baixa`);
        return { ...st, paid: false, route };
      }
      if (st.paid) await store.updateRouteData(ch.id, { capture_method: st.captureMethod ?? null, paid_amount: st.paidAmountCents ?? null });
      return { ...st, route };
    },

    getRoute: (chargeId: string) => store.getRoute(chargeId),
    saveRoute: (r: PixRoute) => store.saveRoute(r),
    /** guarda transaction_nsu / invoice_slug vindos do webhook ou do retorno (só servem para o payment_check) */
    rememberProviderData: (chargeId: string, data: Record<string, unknown>) => store.updateRouteData(chargeId, data),

    async cancel(ch: { id: string; mode: Mode }) {
      const route = await store.getRoute(ch.id);
      if (!route) return false;
      const creds = await credsFor(route.merchantId, ch.mode, route.provider);
      const gw = creds ? gateway(route.provider, creds) : null;
      if (gw?.cancel) await withTimeout(gw.cancel(route), cfg.timeoutMs, route.provider);
      return true; // InfinitePay: link não cancela pela API (com API key, expira sozinho)
    },

    // ---- contas dos provedores (admin) ----
    async putAccount(merchantId: string, mode: Mode, provider: RouterProvider, raw: unknown) {
      const { creds, label } = validateCredentials(provider, raw);
      const now = new Date();
      await store.putAccount({ merchantId, mode, provider, credentials: seal(creds, cfg.credentialsKey, merchantId, provider), label, active: true, createdAt: now, updatedAt: now });
      return { merchantId, mode, provider, label, active: true };
    },
    async listAccounts(merchantId: string) {
      return (await store.listAccounts(merchantId)).map(a => ({ mode: a.mode, provider: a.provider, label: a.label, active: a.active, updatedAt: a.updatedAt.toISOString() }));
    },
    deleteAccount: (merchantId: string, mode: Mode, provider: RouterProvider) => store.deleteAccount(merchantId, mode, provider),
    credsFor,
    /** ambiente/AppID/fetch da Woovi do roteador (admin: subconta e cadastro de webhook) */
    woovi: cfg.woovi,
  };
}

export type PixRouter = ReturnType<typeof createPixRouter>;

/** Pedido impossível para esta loja (ex.: split sem conta Woovi). Vira 400 para o lojista. */
export class RouteRefused extends Error {}
