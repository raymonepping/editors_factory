#!/usr/bin/env bash
# scripts/infra-migrate.sh — apply backend/src/migrations/*.sql, in order, to
# factory-postgres.
#
# Each applied file is recorded with its checksum in factory_meta.migrations
# (a schema the demo's database roles have no access to). A file runs again
# only when it is new or was edited, so a routine `make update` prints one
# line. Every file stays idempotent: a new or wiped database applies them all.
set -euo pipefail
cd "$(dirname -- "$0")/.."

env_value() { sed -n "s/^$1=//p" .env | tail -1; }
psql_() {
  podman exec -i -e PGOPTIONS='-c client_min_messages=warning' factory-postgres \
    psql -U "$(env_value POSTGRES_USER)" -d "$(env_value POSTGRES_DB)" \
    -v ON_ERROR_STOP=1 -q -X "$@"
}

psql_ -c 'CREATE SCHEMA IF NOT EXISTS factory_meta;
  CREATE TABLE IF NOT EXISTS factory_meta.migrations (
    name text PRIMARY KEY, checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now());'

applied=0 total=0
for f in backend/src/migrations/*.sql; do
  total=$((total + 1))
  name=$(basename "$f")
  sum=$(shasum -a 256 "$f" | cut -d' ' -f1)
  [ "$(psql_ -tA -c "SELECT checksum FROM factory_meta.migrations WHERE name = '$name'")" = "$sum" ] && continue
  echo "-- applying $name"
  psql_ < "$f"
  psql_ -c "INSERT INTO factory_meta.migrations (name, checksum) VALUES ('$name', '$sum')
    ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now();"
  applied=$((applied + 1))
done

if [ "$applied" -eq 0 ]; then
  echo "Database schema up to date ($total migrations)."
else
  echo "Applied $applied of $total migrations."
fi
