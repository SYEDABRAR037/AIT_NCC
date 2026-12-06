#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/ops/single-pc"
export NCC_HEALTH_FRONTEND=unavailable NCC_HEALTH_BACKEND=unavailable NCC_HEALTH_FACE=unavailable NCC_HEALTH_MODELS=unavailable NCC_HEALTH_MAIL=unavailable NCC_HEALTH_DB=unavailable
curl --silent --max-time 3 -o /dev/null http://127.0.0.1:4173 && NCC_HEALTH_FRONTEND=reachable || true
curl --silent --max-time 3 -o /dev/null http://127.0.0.1:5050/api/health && NCC_HEALTH_BACKEND=reachable || true
if face_json="$(curl --silent --max-time 3 http://127.0.0.1:8765/health 2>/dev/null)"; then
  NCC_HEALTH_FACE=reachable
  NCC_HEALTH_MODELS="$(printf '%s' "$face_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("ready" if d.get("model_ready") else "not ready/disabled")' 2>/dev/null || printf 'unavailable')"
fi
curl --silent --max-time 3 -o /dev/null http://127.0.0.1:8025 && NCC_HEALTH_MAIL=reachable || true
if [[ -f "$ROOT/.env.ncc-local" ]]; then
  set -a; source "$ROOT/.env.ncc-local"; set +a
  docker compose --env-file "$ROOT/.env.ncc-local" -f "$ROOT/docker-compose.single-pc.yml" exec -T postgres pg_isready -U "$NCC_LOCAL_DB_USER" -d "$NCC_LOCAL_DB_NAME" >/dev/null 2>&1 && NCC_HEALTH_DB=reachable || true
fi
export NCC_HEALTH_FRONTEND NCC_HEALTH_BACKEND NCC_HEALTH_FACE NCC_HEALTH_MODELS NCC_HEALTH_MAIL NCC_HEALTH_DB
python3 - "$ROOT/ops/single-pc/local-status.json" <<'PY'
import datetime, json, os, sys
data={"checkedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(),"services":{"Frontend":os.environ["NCC_HEALTH_FRONTEND"],"Backend API":os.environ["NCC_HEALTH_BACKEND"],"PostgreSQL 17":os.environ["NCC_HEALTH_DB"],"Face service":os.environ["NCC_HEALTH_FACE"],"Face models":os.environ["NCC_HEALTH_MODELS"],"Mailpit":os.environ["NCC_HEALTH_MAIL"]}}
with open(sys.argv[1],"w",encoding="utf-8") as stream: json.dump(data,stream)
os.chmod(sys.argv[1],0o600)
print(json.dumps(data,indent=2))
PY
