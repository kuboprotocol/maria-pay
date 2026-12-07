-- Dona Maria Pay — Plano R$ 50 (src/plan.ts). Só acrescenta; nenhum dado existente muda ou é apagado.
-- plan_expires_at: até quando o Plano R$ 50 vale (null = sem plano). Enquanto vale, a taxa de cada venda é
--   FEE_PRO_PERCENT_BPS (0,45%) do valor; vencido, a loja volta sozinha para a faixa de sp_merchants.fee_tier.
-- plan_charge_id: última cobrança Pix do plano gerada para a loja (para o painel mostrar a que está aberta).
-- sp_plan_payments: cada mensalidade paga (uma linha por cobrança; charge_id único = pagamento não conta duas vezes).
alter table sp_merchants add column if not exists plan_expires_at timestamptz;
alter table sp_merchants add column if not exists plan_charge_id text;
create table if not exists sp_plan_payments (
  id text primary key,
  merchant_id text not null references sp_merchants(id),
  charge_id text not null unique,
  plan text not null default 'pro',
  amount bigint not null,
  period_days integer not null,
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists sp_plan_payments_merchant_idx on sp_plan_payments (merchant_id, created_at desc);
