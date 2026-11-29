-- SniperPay — API v2 (fase "Vender"): produtos, clientes, cupons, checkouts, links,
-- checkout transparente, reembolso e permissões por chave. Rode depois do 002.

-- Permissões por chave. NULL = todas as permissões (chaves antigas continuam funcionando).
alter table sp_api_keys add column if not exists permissions text[];

-- Cobranças: origem (v1, checkout hospedado, link ou transparente) e campos da v2
alter table sp_charges add column if not exists origin text not null default 'v1';
alter table sp_charges add column if not exists checkout_id text;
alter table sp_charges add column if not exists external_id text;
alter table sp_charges add column if not exists customer_id text;
alter table sp_charges add column if not exists coupon text;
alter table sp_charges add column if not exists discount bigint not null default 0;
alter table sp_charges add column if not exists utm jsonb;
alter table sp_charges add column if not exists extra jsonb;
alter table sp_charges add column if not exists refund jsonb;

alter table sp_charges drop constraint if exists sp_charges_status_check;
alter table sp_charges add constraint sp_charges_status_check check (status in ('PENDING','PAID','EXPIRED','CANCELLED','REFUNDED'));

create index if not exists sp_charges_checkout_idx on sp_charges (checkout_id) where checkout_id is not null;
create index if not exists sp_charges_origin_idx on sp_charges (merchant_id, mode, origin, created_at desc);
create index if not exists sp_charges_external_idx on sp_charges (merchant_id, mode, external_id) where external_id is not null;

create table if not exists sp_products (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  external_id text not null,
  name text not null,
  description text,
  price bigint not null check (price >= 1),
  currency text not null default 'BRL',
  image_url text,
  file_url text,
  cycle text check (cycle in ('WEEKLY','MONTHLY','QUARTERLY','SEMIANNUALLY','ANNUALLY')),
  trial_days int,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, mode, external_id)
);
create index if not exists sp_products_list_idx on sp_products (merchant_id, mode, created_at desc);

create table if not exists sp_customers (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  name text,
  email text,
  tax_id text,            -- só dígitos
  cellphone text,
  zip_code text,
  address jsonb,
  metadata jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sp_customers_list_idx on sp_customers (merchant_id, mode, created_at desc);
create index if not exists sp_customers_tax_idx on sp_customers (merchant_id, mode, tax_id) where deleted_at is null;
create index if not exists sp_customers_email_idx on sp_customers (merchant_id, mode, email) where deleted_at is null;

create table if not exists sp_coupons (
  id text primary key,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  code text not null,     -- sempre em maiúsculas
  notes text,
  max_redeems int not null,               -- -1 = ilimitado
  redeems_count int not null default 0,
  discount_kind text not null check (discount_kind in ('PERCENTAGE','FIXED')),
  discount bigint not null,               -- PERCENTAGE: centésimos de % (1000 = 10%); FIXED: centavos
  starts_at timestamptz,
  expires_at timestamptz,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','DISABLED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, mode, code)
);

create table if not exists sp_checkouts (
  id text primary key,                    -- bill_...
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('live','test')),
  frequency text not null check (frequency in ('ONE_TIME','MULTIPLE_PAYMENTS')),
  external_id text,
  items jsonb not null,                   -- [{ id, quantity, name, price }]
  amount bigint not null,
  paid_amount bigint,
  methods jsonb not null,                 -- ["PIX","BOLETO"]
  coupons jsonb not null default '[]',
  status text not null,                   -- PENDING | PAID | REFUNDED | REDEEMED | ACTIVE | CANCELLED
  customer_id text,
  return_url text,
  completion_url text,
  due_date text,
  interest jsonb,
  fine jsonb,
  metadata jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sp_checkouts_list_idx on sp_checkouts (merchant_id, mode, frequency, created_at desc);
create unique index if not exists sp_checkouts_external_uq on sp_checkouts (merchant_id, mode, frequency, external_id) where external_id is not null;

alter table sp_products  enable row level security;
alter table sp_customers enable row level security;
alter table sp_coupons   enable row level security;
alter table sp_checkouts enable row level security;
