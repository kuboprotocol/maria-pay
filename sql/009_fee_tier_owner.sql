-- Dona Maria Pay — faixa 'owner' (loja do dono da Vertal): Pix sem taxa; boleto e cartão = 'platform'.
-- Só troca a regra da coluna; nenhum lojista muda de faixa aqui (o admin liga com PATCH /admin/merchants/:id).
alter table sp_merchants drop constraint if exists sp_merchants_fee_tier_check;
alter table sp_merchants add constraint sp_merchants_fee_tier_check check (fee_tier in ('platform', 'developer', 'owner'));
