-- Dona Maria Pay — roteador Pix (InfinitePay + Woovi). Só acrescenta duas tabelas; nada existente muda.
-- Só são usadas com PIX_ROUTER_ENABLED=true. Com a flag desligada ficam vazias.

-- Conta de cada provedor por lojista. credentials é texto cifrado (AES-256-GCM, chave PIX_ROUTER_CREDENTIALS_KEY,
-- que fica só no ambiente). Nunca guardar InfiniteTag/API key/AppID em texto puro.
create table if not exists sp_psp_accounts (
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  provider text not null check (provider in ('infinitepay', 'woovi')),
  credentials text not null,
  label text,                               -- dica não secreta para o painel ($ab***, "conta própria", "subconta")
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (merchant_id, mode, provider)
);

-- Rota de cada cobrança criada pelo roteador: provedor escolhido, motivo, tentativas (failover) e dados do provedor.
create table if not exists sp_pix_routes (
  charge_id text primary key,               -- pix_char_... (cobrança) ou pixaut_... (Pix Automático)
  merchant_id text not null references sp_merchants(id) on delete cascade,
  kind text not null default 'charge' check (kind in ('charge', 'pix_automatico')),
  provider text not null check (provider in ('infinitepay', 'woovi')),
  provider_ref text not null,               -- order_nsu (InfinitePay) / correlationID (Woovi)
  payment_url text,                         -- link hospedado (InfinitePay) / paymentLinkUrl (Woovi)
  reason text not null,
  attempts jsonb not null default '[]'::jsonb,
  provider_data jsonb,                      -- InfinitePay: invoice_slug, transaction_nsu, capture_method, paid_amount
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sp_pix_routes_provider_ref_idx on sp_pix_routes (provider, provider_ref);
create index if not exists sp_pix_routes_merchant_idx on sp_pix_routes (merchant_id, created_at desc);

alter table sp_psp_accounts enable row level security;
alter table sp_pix_routes   enable row level security;
