#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for service in backend face-service frontend; do
  pidfile="$ROOT/.ncc-${service}.pid"
  [[ -f "$pidfile" ]] || continue
  kill "$(cat "$pidfile")" 2>/dev/null || true
  rm -f "$pidfile"
done
if [[ -f "$ROOT/.env.ncc-local" ]]; then docker compose --env-file "$ROOT/.env.ncc-local" -f "$ROOT/docker-compose.single-pc.yml" --profile local-mail stop; fi
echo "Stopped local processes; PostgreSQL volume retained."
