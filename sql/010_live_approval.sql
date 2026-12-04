-- Dona Maria Pay — aprovação para produção (chaves sp_live_ pelo app). Só acrescenta uma coluna; nada existente muda.
-- null = conta não aprovada (só modo de teste no app). O admin aprova com PATCH /admin/merchants/:id { "liveApproved": true }.
alter table sp_merchants add column if not exists live_approved_at timestamptz;
