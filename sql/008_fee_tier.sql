-- Dona Maria Pay — faixa de taxa por lojista. Só acrescenta uma coluna; nada existente muda de valor.
-- 'platform'  = lojas da própria plataforma (Donas / Dona Maria Pix, Splittpeças, apps da Vertal): taxa cheia.
-- 'developer' = desenvolvedor externo com a própria API key: 50% de desconto na parte Vertal (ver src/fees.ts).
-- Lojistas que já existem ficam 'platform' (continuam pagando a taxa cheia, como antes). Lojistas novos sem faixa
-- informada ficam 'developer'; o código sempre grava a faixa explicitamente (cadastro no app = developer,
-- POST /admin/merchants e scripts/create-key = platform). Trocar: PATCH /admin/merchants/:id { "feeTier": "..." }.
alter table sp_merchants add column if not exists fee_tier text not null default 'platform'
  check (fee_tier in ('platform', 'developer'));
alter table sp_merchants alter column fee_tier set default 'developer';
