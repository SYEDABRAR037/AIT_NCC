#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -f "$ROOT/.env.ncc-local" ]] || { echo "Missing ignored .env.ncc-local." >&2; exit 1; }
set -a; source "$ROOT/.env.ncc-local"; set +a
[[ "${NCC_LOCAL_CONFIRMATION:-}" == "I_CONFIRMED_THIS_IS_A_LOCAL_NCC_INSTALL" && "${NCC_LOCAL_DB_NAME:-}" == ncc_local_* && "${DATABASE_URL:-}" =~ @127\.0\.0\.1:${NCC_LOCAL_PG_HOST_PORT:-55432}/${NCC_LOCAL_DB_NAME} ]] || { echo "Refusing backup: local loopback identity guard failed." >&2; exit 1; }
mkdir -p "$ROOT/backups"; chmod 700 "$ROOT/backups"
out="$ROOT/backups/${NCC_LOCAL_DB_NAME}-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose --env-file "$ROOT/.env.ncc-local" -f "$ROOT/docker-compose.single-pc.yml" exec -T postgres pg_dump -Fc -U "$NCC_LOCAL_DB_USER" "$NCC_LOCAL_DB_NAME" > "$out"
chmod 600 "$out"
echo "Backup created at backups/$(basename "$out") (permissions 600)."
