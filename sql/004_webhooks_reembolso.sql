-- SniperPay — webhooks cadastráveis pela API v2 (secret por webhook + assinatura com a chave pública da SniperPay).
-- Rode depois do 003. O saldo passa a descontar reembolsos (a taxa da venda não volta; ver refund->>'feeReturned').
create table if not exists sp_webhooks (
  id text primary key,                    -- webh_dev_... ou webh_prod_...
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  name text not null,
  endpoint text not null,                 -- só HTTPS
  secret text not null check (length(secret) >= 32),
  events jsonb not null,                  -- ["checkout.completed", ...]
  disabled_at timestamptz,                -- endpoint respondeu 410 Gone
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sp_webhooks_list_idx on sp_webhooks (merchant_id, mode, created_at desc) where deleted_at is null;

alter table sp_webhooks enable row level security;
