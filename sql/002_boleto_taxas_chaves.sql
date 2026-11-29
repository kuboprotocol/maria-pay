-- SniperPay — boleto, carnê, taxas e chaves Pix (rode depois do 001)
alter table sp_charges add column if not exists kind text not null default 'pix' check (kind in ('pix','boleto'));
alter table sp_charges add column if not exists fee bigint not null default 0;
alter table sp_charges add column if not exists boleto jsonb;

create index if not exists sp_charges_provider_idx on sp_charges ((boleto->>'providerChargeId'));
create index if not exists sp_charges_carnet_idx on sp_charges ((boleto->>'carnetId'));

create table if not exists sp_pix_keys (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  key text not null,
  type text not null,            -- evp | cnpj | cpf | email | phone
  created_at timestamptz not null default now(),
  unique (mode, key)
);
alter table sp_pix_keys enable row level security;
