// Conferências no Postgres de teste (as mesmas do app-preview.yml do GitHub, sem depender do psql).
// Uso: node .gitmoom/scripts/pg-check.mjs migracoes|dados   (lê DATABASE_URL)
import postgres from 'postgres';
const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
const show = (t, rows) => { console.log(`\n== ${t}`); console.table(rows); };
const cols = async (t) => {
  const r = await sql`select column_name, data_type, is_nullable from information_schema.columns where table_name = ${t} order by ordinal_position`;
  if (!r.length) throw new Error(`tabela ${t} não existe`);
  show(t, r);
};
try {
  if (process.argv[2] === 'migracoes') {
    show('sp_migrations', await sql`select name from sp_migrations order by name`);
    for (const t of ['sp_merchant_users', 'sp_app_sessions', 'sp_merchant_identities', 'sp_oauth_handoffs']) await cols(t);
    const l = await sql`select column_name from information_schema.columns where table_name='sp_api_keys' and column_name='label'`;
    if (l.length !== 1) throw new Error('sp_api_keys.label não existe');
    console.log('\nsp_api_keys.label: ok');
  } else {
    show('usuários', await sql`select email, left(password_hash, 14) as hash, tax_id from sp_merchant_users`);
    show('sessões', await sql`select count(*)::int as sessoes from sp_app_sessions`);
    show('identidades', await sql`select i.provider, i.subject, u.email, u.password_hash is null as sem_senha, u.tax_id from sp_merchant_identities i join sp_merchant_users u on u.id = i.user_id`);
    const [{ n }] = await sql`select count(*)::int as n from sp_merchant_identities where provider='gitmoon' and subject='ci-user-1'`;
    if (n !== 1) throw new Error(`esperava 1 identidade gitmoon ci-user-1, achei ${n}`);
    show('chaves', await sql`select mode, left(key_prefix, 8) as prefixo, label, revoked_at is not null as revogada from sp_api_keys`);
  }
} finally { await sql.end(); }
