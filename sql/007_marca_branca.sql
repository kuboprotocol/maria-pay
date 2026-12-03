-- Marca branca por lojista: o pagador vê só o nome e o logo do lojista nas páginas /pay/* (sem "Dona Maria Pay").
alter table sp_merchants add column if not exists white_label boolean not null default false;
alter table sp_merchants add column if not exists brand_name text;
alter table sp_merchants add column if not exists brand_logo_url text;
