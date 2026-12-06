#!/usr/bin/env bash
# Foreground service entrypoint for systemd/launchd KeepAlive.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -f "$ROOT/.env.ncc-local" ]] || { echo "Missing ignored .env.ncc-local." >&2; exit 1; }
set -a; source "$ROOT/.env.ncc-local"; set +a
[[ "${NCC_LOCAL_CONFIRMATION:-}" == "I_CONFIRMED_THIS_IS_A_LOCAL_NCC_INSTALL" && "${NCC_LOCAL_DB_NAME:-}" == ncc_local_* && "${DATABASE_URL:-}" =~ @127\.0\.0\.1:${NCC_LOCAL_PG_HOST_PORT:-55432}/${NCC_LOCAL_DB_NAME} ]] || { echo "Local loopback identity guard failed." >&2; exit 1; }
cd "$ROOT"
docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml --profile local-mail up -d
for _ in {1..40}; do docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml exec -T postgres pg_isready -U "$NCC_LOCAL_DB_USER" -d "$NCC_LOCAL_DB_NAME" >/dev/null 2>&1 && break; sleep 2; done
docker compose --env-file .env.ncc-local -f docker-compose.single-pc.yml exec -T postgres psql -U "$NCC_LOCAL_DB_USER" -d "$NCC_LOCAL_DB_NAME" -Atqc 'select version()' | grep -q 'PostgreSQL 17' || { echo "Local PostgreSQL version verification failed." >&2; exit 1; }
export PRISMA_DONT_LOAD_DOTENV=1
cd "$ROOT/backend"; npx prisma migrate deploy
cd "$ROOT/frontend"; npm run build
cd "$ROOT"
children=()
cleanup() { for pid in "${children[@]:-}"; do kill "$pid" 2>/dev/null || true; done; wait || true; }
trap cleanup EXIT INT TERM
(cd "$ROOT/backend" && npm run dev) & children+=("$!")
(cd "$ROOT/face-service" && if [[ -x .venv/bin/uvicorn ]]; then .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8765; else echo "Face service venv missing; face processing remains unavailable."; while sleep 3600; do :; done; fi) & children+=("$!")
(cd "$ROOT/frontend" && npm run preview -- --host 127.0.0.1 --port 4173) & children+=("$!")
while :; do
  for pid in "${children[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then wait "$pid" || true; exit 1; fi
  done
  sleep 2
done
