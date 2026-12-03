-- Caixinhas: uma conta (dono, ex.: Vertal Company) com até 10 caixinhas. Cada caixinha é um lojista (sp_merchants)
-- que já tem as próprias chaves de API, webhooks, cobranças, saldo e extrato. Esta migração só acrescenta:
--  - sp_accounts (a conta dona das caixinhas);
--  - sp_merchants.account_id (a que conta a caixinha pertence) + limite de 10 por conta no próprio banco;
--  - sp_caixinha_transfers (mover dinheiro entre caixinhas da mesma conta: livro-caixa imutável).
-- Pode rodar mais de uma vez sem efeito extra. Nenhuma cobrança, chave ou webhook muda.

create table if not exists sp_accounts (
  id text primary key,                    -- acc_...
  name text not null,
  tax_id text,                            -- CPF ou CNPJ do dono, só dígitos (opcional)
  created_at timestamptz not null default now()
);
alter table sp_accounts enable row level security;

alter table sp_merchants add column if not exists account_id text references sp_accounts(id);
create index if not exists sp_merchants_account_idx on sp_merchants (account_id, created_at);

-- Lojistas que já existem viram a caixinha única da própria conta (acc_<mesmo sufixo do mer_>).
insert into sp_accounts (id, name, created_at)
  select 'acc_' || substr(m.id, strpos(m.id, '_') + 1), m.name, m.created_at
  from sp_merchants m where m.account_id is null
  on conflict (id) do nothing;
update sp_merchants set account_id = 'acc_' || substr(id, strpos(id, '_') + 1) where account_id is null;

-- Limite de 10 caixinhas por conta, garantido no banco (também com cadastros ao mesmo tempo:
-- a linha da conta fica travada até o fim da transação).
create or replace function sp_caixinhas_limit() returns trigger language plpgsql as $$
declare n int;
begin
  if new.account_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.account_id is not distinct from old.account_id then return new; end if;
  perform 1 from sp_accounts where id = new.account_id for update;
  select count(*) into n from sp_merchants where account_id = new.account_id and id <> new.id;
  if n >= 10 then
    raise exception 'limite de 10 caixinhas por conta' using errcode = '23514', constraint = 'sp_caixinhas_limit';
  end if;
  return new;
end $$;
drop trigger if exists sp_caixinhas_limit_trg on sp_merchants;
create trigger sp_caixinhas_limit_trg before insert or update of account_id on sp_merchants
  for each row execute function sp_caixinhas_limit();

-- Mover dinheiro entre caixinhas da mesma conta. Cada linha é um lançamento: sai de uma, entra na outra.
-- Não se edita nem se apaga (trigger abaixo); para desfazer, faz-se um movimento de volta.
create table if not exists sp_caixinha_transfers (
  id text primary key,                    -- mov_...
  account_id text not null references sp_accounts(id),
  mode text not null check (mode in ('live','test')),
  from_merchant_id text not null references sp_merchants(id),
  to_merchant_id text not null references sp_merchants(id),
  amount bigint not null check (amount > 0),
  note text,
  created_by text,                        -- usr_... de quem moveu
  created_at timestamptz not null default now(),
  check (from_merchant_id <> to_merchant_id)
);
create index if not exists sp_caixinha_transfers_from_idx on sp_caixinha_transfers (from_merchant_id, mode, created_at desc);
create index if not exists sp_caixinha_transfers_to_idx on sp_caixinha_transfers (to_merchant_id, mode, created_at desc);
alter table sp_caixinha_transfers enable row level security;

create or replace function sp_caixinha_transfers_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'movimentos entre caixinhas não podem ser alterados nem apagados';
end $$;
drop trigger if exists sp_caixinha_transfers_immutable_trg on sp_caixinha_transfers;
create trigger sp_caixinha_transfers_immutable_trg before update or delete on sp_caixinha_transfers
  for each row execute function sp_caixinha_transfers_immutable();
