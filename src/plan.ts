// Plano R$ 50 (pedido do Laércio, 06/12/2026): o lojista paga a mensalidade e, enquanto o plano vale, a taxa da
// Dona Maria Pay em cada venda é FEE_PRO_PERCENT_BPS (0,45%) do valor, no lugar das taxas fixas (src/fees.ts).
//
// A mensalidade é cobrada pela própria Dona Maria Pay: um Pix de R$ 50,00 criado na conta que recebe os planos
// (PLAN_BILLING_MERCHANT_ID, a loja da Vertal). Quando esse Pix é confirmado (webhook ou consulta ao provedor, o
// mesmo markPaid de qualquer cobrança), o plano da loja assinante ganha PLAN_PRO_PERIOD_DAYS dias: a partir do
// vencimento atual, se ainda vale, ou a partir de agora. Vencido, a loja volta sozinha para a faixa gravada.
// Sem PLAN_BILLING_MERCHANT_ID, o botão de assinar responde que o plano ainda não está liberado.
import { PRO_PERCENT_BPS, planActive } from './fees.js';
import { newId, type Mode } from './ids.js';
import type { Charge, Merchant, Store } from './store.js';

const envInt = (k: string) => (process.env[k] ? Number(process.env[k]) : undefined);

export const PLAN_ID = 'pro';
export const PLAN_NAME = 'Plano R$ 50';

export interface PlanConfig {
  /** mensalidade em centavos (padrão R$ 50,00) */
  priceCents: number;
  /** quantos dias cada pagamento libera (padrão 30) */
  periodDays: number;
  /** loja que recebe as mensalidades (a da Vertal). Vazio = assinatura desligada. */
  billingMerchantId: string;
  /** modo da cobrança do plano. Sempre 'live' em produção; os testes usam 'test'. */
  chargeMode: Mode;
  /** quanto tempo o Pix da mensalidade fica aberto, em segundos (padrão 24 h) */
  chargeExpiresIn: number;
  /** percentual por venda com o plano, em pontos-base (45 = 0,45%) */
  percentBps: number;
}

export function planConfig(over: Partial<PlanConfig> = {}): PlanConfig {
  return {
    priceCents: envInt('PLAN_PRO_PRICE_CENTS') ?? 5000,
    periodDays: envInt('PLAN_PRO_PERIOD_DAYS') ?? 30,
    billingMerchantId: process.env.PLAN_BILLING_MERCHANT_ID ?? '',
    chargeMode: 'live',
    chargeExpiresIn: 24 * 3600,
    percentBps: PRO_PERCENT_BPS,
    ...over,
  };
}

/** Metadados gravados na cobrança do plano. O que conta para ativar é a conta que recebeu + estes campos. */
export interface PlanChargeMeta { mariapayPlan: typeof PLAN_ID; subscriberMerchantId: string; periodDays: number; planAmount: number }

export const planChargeMeta = (subscriberMerchantId: string, cfg: PlanConfig): PlanChargeMeta =>
  ({ mariapayPlan: PLAN_ID, subscriberMerchantId, periodDays: cfg.periodDays, planAmount: cfg.priceCents });

/**
 * A cobrança é uma mensalidade do plano? Só vale se foi criada na conta que recebe os planos, no modo certo,
 * com os metadados do plano e o valor batendo com o que foi pedido. Qualquer outra cobrança com metadados
 * parecidos (outra loja, modo de teste) é ignorada.
 */
export function planMetaOf(ch: Charge, cfg: PlanConfig): PlanChargeMeta | null {
  if (!cfg.billingMerchantId || ch.merchantId !== cfg.billingMerchantId || ch.mode !== cfg.chargeMode) return null;
  const m = ch.metadata as Partial<PlanChargeMeta> | null;
  if (!m || m.mariapayPlan !== PLAN_ID || typeof m.subscriberMerchantId !== 'string') return null;
  if (typeof m.planAmount !== 'number' || m.planAmount !== ch.amount) return null;
  const days = typeof m.periodDays === 'number' && Number.isInteger(m.periodDays) && m.periodDays > 0 && m.periodDays <= 366 ? m.periodDays : null;
  if (!days) return null;
  return { mariapayPlan: PLAN_ID, subscriberMerchantId: m.subscriberMerchantId, periodDays: days, planAmount: m.planAmount };
}

/** Chamado a cada cobrança paga (markPaid). Se for mensalidade do plano, ativa ou renova. Idempotente. */
export async function onPlanChargePaid(store: Store, ch: Charge, cfg: PlanConfig) {
  if (ch.status !== 'PAID') return null;
  const meta = planMetaOf(ch, cfg);
  if (!meta) return null;
  const r = await store.applyPlanPayment({
    id: newId('plan_pay'), merchantId: meta.subscriberMerchantId, chargeId: ch.id, plan: PLAN_ID, amount: ch.amount, periodDays: meta.periodDays,
  });
  if (r.applied) console.log(`[plano] ${meta.subscriberMerchantId} pagou ${ch.id}: ${PLAN_NAME} até ${r.expiresAt?.toISOString()}`);
  return r;
}

/** Situação do plano para o painel. */
export function planStatus(m: Merchant | null, cfg: PlanConfig, now = new Date()) {
  const active = planActive(m, now);
  const expiresAt = m?.planExpiresAt ?? null;
  return {
    id: PLAN_ID, name: PLAN_NAME, priceCents: cfg.priceCents, periodDays: cfg.periodDays, percentBps: cfg.percentBps,
    percentFormatted: (cfg.percentBps / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%',
    available: !!cfg.billingMerchantId,
    active,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    daysLeft: active && expiresAt ? Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000) : 0,
    /** a loja dona (faixa 'owner') já tem Pix sem taxa: o plano não muda nada para ela */
    ownerTier: m?.feeTier === 'owner',
  };
}
