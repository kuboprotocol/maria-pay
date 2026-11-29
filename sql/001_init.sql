-- SniperPay — schema inicial (rode no SQL Editor do Supabase)
create table if not exists sp_merchants (
  id text primary key,
  name text not null,
  webhook_url text,
  webhook_secret text,
  created_at timestamptz not null default now()
);

create table if not exists sp_api_keys (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  key_hash text not null unique,      -- sha256 da chave; a chave em texto nunca é salva
  key_prefix text not null,           -- ex.: sp_live_AbCd (para exibir no painel)
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists sp_charges (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  provider text not null,
  txid text not null unique,
  amount bigint not null check (amount > 0),
  description text,
  status text not null check (status in ('PENDING','PAID','EXPIRED','CANCELLED')),
  br_code text not null,
  customer jsonb,
  metadata jsonb,
  end_to_end_id text,
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sp_charges_merchant_idx on sp_charges (merchant_id, mode, created_at desc);

-- Acesso só pelo backend (service role / conexão direta). Bloqueia a API pública do Supabase.
alter table sp_merchants enable row level security;
alter table sp_api_keys  enable row level security;
alter table sp_charges   enable row level security;
