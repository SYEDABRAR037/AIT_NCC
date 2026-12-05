#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.env.ncc-local"
[[ -f "$ENV_FILE" ]] || { echo "Missing ignored .env.ncc-local; copy .env.ncc-local.example and fill local values." >&2; exit 1; }
set -a; source "$ENV_FILE"; set +a
[[ "${NCC_LOCAL_CONFIRMATION:-}" == "I_CONFIRMED_THIS_IS_A_LOCAL_NCC_INSTALL" ]] || { echo "Local confirmation missing." >&2; exit 1; }
[[ "${DATABASE_URL:-}" =~ @127\.0\.0\.1:${NCC_LOCAL_PG_HOST_PORT:-55432}/${NCC_LOCAL_DB_NAME} ]] || { echo "DATABASE_URL must target local loopback PostgreSQL." >&2; exit 1; }
[[ "${NCC_LOCAL_DB_NAME:-}" == ncc_local_* ]] || { echo "Database name must start ncc_local_." >&2; exit 1; }
command -v docker >/dev/null || { echo "Docker is required." >&2; exit 1; }
cd "$ROOT"
docker compose --env-file "$ENV_FILE" -f docker-compose.single-pc.yml up -d postgres
docker compose --env-file "$ENV_FILE" -f docker-compose.single-pc.yml --profile local-mail up -d mailpit
for _ in {1..40}; do
  if docker compose --env-file "$ENV_FILE" -f docker-compose.single-pc.yml exec -T postgres pg_isready -U "$NCC_LOCAL_DB_USER" -d "$NCC_LOCAL_DB_NAME" >/dev/null 2>&1; then break; fi
  sleep 2
done
docker compose --env-file "$ENV_FILE" -f docker-compose.single-pc.yml exec -T postgres psql -U "$NCC_LOCAL_DB_USER" -d "$NCC_LOCAL_DB_NAME" -Atqc 'select version()' | grep -q 'PostgreSQL 17' || { echo "Database version check failed." >&2; exit 1; }
export PRISMA_DONT_LOAD_DOTENV=1
cd "$ROOT/backend"
npx prisma migrate deploy
npm run dev > "$ROOT/.ncc-backend.log" 2>&1 & echo $! > "$ROOT/.ncc-backend.pid"
cd "$ROOT/face-service"
if [[ -x .venv/bin/uvicorn ]]; then .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8765 > "$ROOT/.ncc-face-service.log" 2>&1 & echo $! > "$ROOT/.ncc-face-service.pid"; else echo "Face service venv missing; it was not started."; fi
echo "PostgreSQL, Mailpit and backend started. Start frontend with: cd frontend && npm run dev -- --host 127.0.0.1"
echo "Mailpit: http://127.0.0.1:8025. Logs are in ignored .ncc-*.log files."
