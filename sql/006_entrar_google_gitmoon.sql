-- Maria Pay — Entrar com Google e Entrar com GitMoon no app do lojista (/app).
-- Só acrescenta: duas tabelas novas e duas colunas que deixam de ser obrigatórias (nenhum dado muda).

-- Contas criadas pelo Google/GitMoon não têm senha nem CPF/CNPJ no começo
-- (o CPF/CNPJ é pedido em Conta e é obrigatório antes das chaves de produção).
alter table sp_merchant_users alter column password_hash drop not null;
alter table sp_merchant_users alter column tax_id drop not null;

-- Login externo ligado a um usuário do app: provedor + sub do id_token (OpenID Connect)
create table if not exists sp_merchant_identities (
  id text primary key,                    -- idn_...
  user_id text not null references sp_merchant_users(id) on delete cascade,
  provider text not null,                 -- google | gitmoon
  subject text not null,                  -- claim sub do provedor
  email text,                             -- e-mail informado pelo provedor no primeiro acesso
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists sp_merchant_identities_provider_subject_uq on sp_merchant_identities (provider, subject);
create index if not exists sp_merchant_identities_user_idx on sp_merchant_identities (user_id);

-- App Android: o login roda no navegador do sistema (o Google não aceita WebView) e volta ao app com um
-- código de uso único (2 min). Guarda só o sha256 do código e o desafio PKCE gerado pelo próprio app.
create table if not exists sp_oauth_handoffs (
  id text primary key,                    -- sha256 do código
  user_id text not null references sp_merchant_users(id) on delete cascade,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  challenge text not null,                -- base64url(sha256(verificador guardado no app))
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists sp_oauth_handoffs_expires_idx on sp_oauth_handoffs (expires_at);

alter table sp_merchant_identities enable row level security;
alter table sp_oauth_handoffs      enable row level security;
