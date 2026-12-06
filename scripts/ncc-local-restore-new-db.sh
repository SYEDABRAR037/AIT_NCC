#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -f "$ROOT/.env.ncc-local" ]] || { echo "Missing ignored .env.ncc-local." >&2; exit 1; }
set -a; source "$ROOT/.env.ncc-local"; set +a
dump="${1:-}"; db="${2:-}"
[[ "${NCC_LOCAL_CONFIRMATION:-}" == "I_CONFIRMED_THIS_IS_A_LOCAL_NCC_INSTALL" && "${DATABASE_URL:-}" =~ @127\.0\.0\.1:${NCC_LOCAL_PG_HOST_PORT:-55432}/${NCC_LOCAL_DB_NAME} ]] || { echo "Refusing restore: local loopback identity guard failed." >&2; exit 1; }
[[ -f "$dump" && "$db" == ncc_local_restore_* && "$db" != "$NCC_LOCAL_DB_NAME" ]] || { echo "Usage: $0 backups/file.dump ncc_local_restore_<unique-suffix>" >&2; exit 1; }
cd "$ROOT"
docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml exec -T postgres createdb -U "$NCC_LOCAL_DB_USER" -O "$NCC_LOCAL_DB_USER" "$db"
docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml exec -T postgres pg_restore -U "$NCC_LOCAL_DB_USER" -d "$db" --no-owner < "$dump"
docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml exec -T postgres psql -U "$NCC_LOCAL_DB_USER" -d "$db" -Atqc 'select current_database(), version()' | grep -q 'PostgreSQL 17' || { echo "Restored database identity check failed." >&2; exit 1; }
echo "Restore verified in a separate local PostgreSQL 17 database: $db."
