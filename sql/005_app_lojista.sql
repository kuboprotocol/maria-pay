-- Maria Pay — app do lojista (/app): contas de acesso, sessões e nome nas chaves de API.
-- Só acrescenta: nenhuma tabela ou coluna existente muda. Rode depois do 004.

-- Acesso ao app: um usuário por lojista (e-mail + senha com scrypt). A senha em texto nunca é salva.
create table if not exists sp_merchant_users (
  id text primary key,                    -- usr_...
  merchant_id text not null references sp_merchants(id) on delete cascade,
  email text not null,                    -- sempre em minúsculas
  password_hash text not null,            -- scrypt$N$r$p$salt$hash
  tax_id text not null,                   -- CPF ou CNPJ do lojista, só dígitos
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists sp_merchant_users_email_uq on sp_merchant_users (lower(email));
create index if not exists sp_merchant_users_merchant_idx on sp_merchant_users (merchant_id);

-- Sessões do app (cookie httpOnly). Guarda só o sha256 do token do cookie.
create table if not exists sp_app_sessions (
  id text primary key,                    -- sha256 do token
  user_id text not null references sp_merchant_users(id) on delete cascade,
  merchant_id text not null references sp_merchants(id) on delete cascade,
  mode text not null default 'test' check (mode in ('live','test')),
  csrf text not null,                     -- token enviado no header X-CSRF-Token em toda escrita
  user_agent text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists sp_app_sessions_expires_idx on sp_app_sessions (expires_at);

-- Nome opcional da chave de API, dado pelo lojista no app
alter table sp_api_keys add column if not exists label text;

alter table sp_merchant_users enable row level security;
alter table sp_app_sessions   enable row level security;
