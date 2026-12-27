#!/usr/bin/env bash
# Postgres descartável dentro do job do GitMoon Action (sem serviço, sem root, sem recurso pago).
# start: baixa os binários do Postgres (pacote npm @embedded-postgres/linux-x64) para uma pasta temporária,
#        cria um cluster novo, sobe numa porta livre (só 127.0.0.1) e escreve DATABASE_URL/PG_TEMP_DIR em $GITHUB_ENV.
# stop:  para o Postgres e apaga a pasta (cluster + binários). Rode sempre no fim, mesmo com falha.
set -euo pipefail
cmd="${1:-start}"
if [ "$cmd" = "start" ]; then
  d="$(mktemp -d /tmp/mariapay-pg-XXXXXX)"
  ( cd "$d" && npm init -y >/dev/null && npm install --no-audit --no-fund --no-save --silent @embedded-postgres/linux-x64 >/dev/null )
  bin="$(dirname "$(find "$d/node_modules/@embedded-postgres" -type f -name initdb | head -n1)")"
  [ -x "$bin/initdb" ] || chmod +x "$bin"/* 2>/dev/null || true
  lib="$(dirname "$bin")/lib"
  # O Postgres não roda como root: no motor (root) roda como o usuário sem privilégio "node".
  AS=(env "LD_LIBRARY_PATH=$lib")
  if [ "$(id -u)" = "0" ]; then chown -R node:node "$d"; AS=(runuser -u node -- env "LD_LIBRARY_PATH=$lib"); fi
  port="$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
  pw="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
  printf '%s' "$pw" > "$d/pw"; chmod 600 "$d/pw"; [ "$(id -u)" = "0" ] && chown node:node "$d/pw"
  "${AS[@]}" "$bin/initdb" -D "$d/data" -U postgres --pwfile="$d/pw" -A scram-sha-256 -E UTF8 --locale=C >/dev/null
  rm -f "$d/pw"
  "${AS[@]}" "$bin/pg_ctl" -D "$d/data" -l "$d/pg.log" -w -o "-p $port -k $d -c listen_addresses=127.0.0.1" start >/dev/null
  url="postgres://postgres:$pw@127.0.0.1:$port/postgres"
  node -e "const p=require('$d/node_modules/@embedded-postgres/linux-x64/package.json');console.log('Postgres temporário',p.version)" 2>/dev/null || true
  "${AS[@]}" "$bin/postgres" --version
  # banco do teste (mesmo nome do GitHub)
  "${AS[@]}" PGPASSWORD="$pw" "$bin/psql" -h 127.0.0.1 -p "$port" -U postgres -qc "create database mariapay" 2>/dev/null \
    || node -e "const pg=require('postgres');const s=pg(process.argv[1]);s.unsafe('create database mariapay').then(()=>s.end()).catch(e=>{console.error(e.message);process.exit(1)})" "$url"
  {
    echo "PG_TEMP_DIR=$d"; echo "PG_TEMP_BIN=$bin"; echo "PG_TEMP_PORT=$port"
    echo "DATABASE_URL=postgres://postgres:$pw@127.0.0.1:$port/mariapay"
  } >> "$GITHUB_ENV"
  echo "$d" > "/tmp/mariapay-pg-$GITMOON_RUN_ID"
  echo "Postgres de teste no ar em 127.0.0.1:$port (pasta temporária, apagada no fim)."
else
  d="${PG_TEMP_DIR:-$(cat "/tmp/mariapay-pg-$GITMOON_RUN_ID" 2>/dev/null || true)}"
  [ -n "$d" ] && [ -d "$d" ] || { echo "Nada para limpar."; exit 0; }
  bin="$(dirname "$(find "$d/node_modules/@embedded-postgres" -type f -name pg_ctl | head -n1)")"
  lib="$(dirname "$bin")/lib"; AS=(env "LD_LIBRARY_PATH=$lib")
  [ "$(id -u)" = "0" ] && AS=(runuser -u node -- env "LD_LIBRARY_PATH=$lib")
  "${AS[@]}" "$bin/pg_ctl" -D "$d/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$d" "/tmp/mariapay-pg-$GITMOON_RUN_ID"
  echo "Postgres de teste parado e apagado."
fi
