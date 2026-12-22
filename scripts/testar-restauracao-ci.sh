#!/usr/bin/env bash
# Somente CI com Postgres descartável, sem TLS e dados fictícios. NÃO utiliza a URL do Supabase.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${WF_TEST_DATABASE_URL:-}" == "postgresql://workflow_ci:workflow_ci@127.0.0.1:5432/workflow_ci" ]] || {
  echo "Teste reservado ao PostgreSQL descartável do GitHub Actions." >&2; exit 1;
}
tmp="$(mktemp -d)"
origem_criada=0; destino_criado=0
pg(){
  docker run --rm -i --network host -e PGPASSWORD=workflow_ci postgres:17-bookworm "$@"
}
psql_ci(){
  local db="$1";shift
  pg psql --host=127.0.0.1 --port=5432 --username=workflow_ci --dbname="$db" --no-password -v ON_ERROR_STOP=1 -At "$@"
}
limpar(){
  if [[ "$destino_criado" == 1 ]];then psql_ci workflow_ci -c 'DROP DATABASE workflow_ci_restore' >/dev/null || true;fi
  if [[ "$origem_criada" == 1 ]];then psql_ci workflow_ci -c 'DROP SCHEMA workflow CASCADE' >/dev/null || true;fi
  rm -rf -- "$tmp"
}
trap limpar EXIT
[[ "$(psql_ci workflow_ci -c "SELECT count(*) FROM pg_namespace WHERE nspname='workflow'")" == 0 ]]
[[ "$(psql_ci workflow_ci -c "SELECT count(*) FROM pg_database WHERE datname='workflow_ci_restore'")" == 0 ]]
psql_ci workflow_ci -c 'CREATE SCHEMA workflow' >/dev/null;origem_criada=1
psql_ci workflow_ci -c "CREATE TABLE workflow.fixture(id integer PRIMARY KEY, valor text NOT NULL); INSERT INTO workflow.fixture VALUES (1,'dado fictício'), (2,'segundo dado fictício')" >/dev/null
pg pg_dump --host=127.0.0.1 --port=5432 --username=workflow_ci --dbname=workflow_ci --no-password --format=custom --schema=workflow > "$tmp/dump"
[[ -s "$tmp/dump" ]]
pg pg_restore --list < "$tmp/dump" > /dev/null
psql_ci workflow_ci -c 'CREATE DATABASE workflow_ci_restore' >/dev/null;destino_criado=1
pg pg_restore --host=127.0.0.1 --port=5432 --username=workflow_ci --dbname=workflow_ci_restore --no-password --no-owner --exit-on-error < "$tmp/dump"
orig="$(psql_ci workflow_ci -c "SELECT md5(string_agg(id::text||':'||valor,',' ORDER BY id)) FROM workflow.fixture")"
rest="$(psql_ci workflow_ci_restore -c "SELECT md5(string_agg(id::text||':'||valor,',' ORDER BY id)) FROM workflow.fixture")"
[[ -n "$orig" && "$orig" == "$rest" ]]
echo "pg_dump/pg_restore: restauração integral da amostra em banco descartável — OK."
