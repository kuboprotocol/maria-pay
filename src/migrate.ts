import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type postgres from 'postgres';

/** Aplica sql/*.sql em ordem, uma única vez cada (tabela sp_migrations). Seguro para rodar a cada boot. */
export async function migrate(sql: postgres.Sql, dir = join(process.cwd(), 'sql')) {
  await sql`create table if not exists sp_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql`select name from sp_migrations`).map(r => r.name as string));
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const text = readFileSync(join(dir, file), 'utf8');
    await sql.begin(async tx => {
      await tx.unsafe(text);
      await tx`insert into sp_migrations (name) values (${file})`;
    });
    console.log(`[migrate] aplicada ${file}`);
  }
}
