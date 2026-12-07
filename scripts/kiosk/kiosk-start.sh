#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/kiosk-common.sh"

FRONTEND_ROOT="$REPO_ROOT/frontend"
BACKEND_ROOT="$REPO_ROOT/backend"
FACE_ROOT="$FACE_SERVICE_ROOT"
POSTGRES_PORT=55432
MAILPIT_PORT=8025
POSTGRES_ID=""
MAILPIT_ID=""

fail() { echo "ERROR: $*" >&2; exit 1; }

# Serialize concurrent double-clicks so one startup cannot evict another's servers.
START_LOCK_DIR="$KIOSK_LOG_DIR/start.lock"
if ! mkdir "$START_LOCK_DIR" 2>/dev/null; then
  lock_owner="$(cat "$START_LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$lock_owner" =~ ^[0-9]+$ ]] && kill -0 "$lock_owner" 2>/dev/null; then
    fail "Another kiosk startup is already running (PID $lock_owner); wait for its health summary."
  fi
  rm -f "$START_LOCK_DIR/pid"
  rmdir "$START_LOCK_DIR" 2>/dev/null || fail "Could not clear a stale kiosk startup lock safely."
  mkdir "$START_LOCK_DIR" 2>/dev/null || fail "Another kiosk startup acquired the lock; retry after it finishes."
fi
printf '%s\n' "$$" > "$START_LOCK_DIR/pid"
release_start_lock() { rm -f "$START_LOCK_DIR/pid"; rmdir "$START_LOCK_DIR" 2>/dev/null || true; }
trap release_start_lock EXIT

for tool in docker open lsof curl python3 npm; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command not found: $tool"
done
[[ -f "$LOCAL_ENV_FILE" ]] || fail "Local backend environment file not found: $LOCAL_ENV_FILE (run the one-time kiosk setup or set NCC_LOCAL_ENV_FILE)."
[[ -f "$FRONTEND_ENV_FILE" ]] || fail "Local frontend environment file not found: $FRONTEND_ENV_FILE (run the one-time kiosk setup or set NCC_FRONTEND_ENV_FILE)."
[[ -x "$FACE_ROOT/.venv/bin/python" ]] || fail "Face-service Python environment not found: $FACE_ROOT/.venv"
[[ -d "$FACE_ROOT/models" ]] || fail "Face-service models directory is missing: $FACE_ROOT/models"
for model in face_detection_yunet_2023mar.onnx face_recognition_sface_2021dec.onnx MiniFASNetV1SE.onnx MiniFASNetV2.onnx download-manifest.json; do
  [[ -r "$FACE_ROOT/models/$model" ]] || fail "Required local face model artifact is missing: $FACE_ROOT/models/$model"
done
[[ -d "$FRONTEND_ROOT/node_modules" ]] || fail "Frontend dependencies are missing from this branch worktree."
[[ -d "$BACKEND_ROOT/node_modules" ]] || fail "Backend dependencies are missing from this branch worktree."

# Load only ignored local files. Nothing from either file is printed.
set -a
source "$LOCAL_ENV_FILE"
source "$FRONTEND_ENV_FILE"
set +a

[[ "${NCC_LOCAL_MAIL_SINK_ENABLED:-}" == true ]] || fail "NCC_LOCAL_MAIL_SINK_ENABLED must be true in the local-only env file."
[[ "${NCC_LOCAL_MAIL_SINK_SMTP_HOST:-}" == 127.0.0.1 && "${NCC_LOCAL_MAIL_SINK_SMTP_PORT:-}" == 1025 ]] || fail "Local Mailpit SMTP must target 127.0.0.1:1025."
[[ "${BIOMETRICS_ENABLED:-}" == true && "${BIOMETRIC_LOCAL_VOLUNTEER_MODE:-}" == true ]] || fail "The existing local env must explicitly enable local volunteer mode; production settings are not accepted here."
[[ "${FACE_SERVICE_MODE:-}" == local-volunteer && "${FACE_MODEL_ARTIFACTS_CLEARED:-}" == true ]] || fail "The face-service local-volunteer and local model flags are not enabled in the ignored local env."
[[ "${PRISMA_DONT_LOAD_DOTENV:-}" == 1 ]] || fail "PRISMA_DONT_LOAD_DOTENV must be 1 for this local setup."
[[ "${NCC_ATTENDANCE_IT_RUN_ID:-}" =~ ^[[:xdigit:]-]{32,36}$ ]] || fail "Disposable local database run ID is missing or malformed."
[[ "${NCC_ATTENDANCE_IT_DATABASE_NAME:-}" == ncc_attendance_test_* ]] || fail "Configured database is not named as the disposable NCC attendance test database."
[[ -n "${NCC_ATTENDANCE_IT_DATABASE_ROLE:-}" ]] || fail "Disposable local database role is not configured."
[[ "${DATABASE_URL:-}" == postgresql://*@127.0.0.1:55432/* || "${DATABASE_URL:-}" == postgres://*@127.0.0.1:55432/* ]] || fail "DATABASE_URL must point to loopback port 55432."
[[ "${DIRECT_URL:-}" == postgresql://*@127.0.0.1:55432/* || "${DIRECT_URL:-}" == postgres://*@127.0.0.1:55432/* ]] || fail "DIRECT_URL must point to loopback port 55432."
db_authority="${DATABASE_URL#*://}"; db_authority="${db_authority%%/*}"
db_user="${db_authority%@*}"; db_user="${db_user%%:*}"
db_name="${DATABASE_URL##*/}"; db_name="${db_name%%\?*}"
direct_authority="${DIRECT_URL#*://}"; direct_authority="${direct_authority%%/*}"
direct_user="${direct_authority%@*}"; direct_user="${direct_user%%:*}"
direct_name="${DIRECT_URL##*/}"; direct_name="${direct_name%%\?*}"
run_suffix="${NCC_ATTENDANCE_IT_RUN_ID//-/}"
[[ "$db_user" =~ ^[A-Za-z0-9_]+$ && "$db_name" =~ ^[A-Za-z0-9_]+$ ]] || fail "Disposable database identity contains unsupported characters."
[[ "$direct_user" == "$db_user" && "$direct_name" == "$db_name" ]] || fail "DIRECT_URL must identify the same loopback disposable database and role as DATABASE_URL."
[[ "$db_user" == "$NCC_ATTENDANCE_IT_DATABASE_ROLE" ]] || fail "DATABASE_URL role does not match the explicit disposable local role identity."
[[ "$db_name" == "$NCC_ATTENDANCE_IT_DATABASE_NAME" && "$db_name" == "ncc_attendance_test_${run_suffix}" ]] || fail "DATABASE_URL name does not match the disposable database identity guard."
[[ "${VITE_API_BASE_URL:-}" == http://127.0.0.1:5050 ]] || fail "VITE_API_BASE_URL must already point to http://127.0.0.1:5050 in the ignored frontend env."
[[ "${VITE_LOCAL_BIOMETRIC_VOLUNTEER_MODE:-}" == true ]] || fail "Local volunteer UI flag is not enabled in the ignored frontend env."
[[ "${VITE_LOCAL_SCAN_DIAGNOSTICS:-}" == true ]] || fail "Local scan diagnostics flag is not enabled in the ignored frontend env."
[[ "${VITE_PUBLIC_PREVIEW_MODE:-}" == false ]] || fail "Public preview mode must be false for the local frontend."
case ",${CORS_ORIGIN:-}," in
  *,http://127.0.0.1:3000,*) ;;
  *) fail "CORS_ORIGIN in the ignored local env does not allow exactly the required frontend origin http://127.0.0.1:3000." ;;
esac

# Start Docker Desktop if needed; this never creates or recreates containers.
if ! docker info >/dev/null 2>&1; then
  echo "Docker Desktop is not ready; opening Docker Desktop and waiting up to 120 seconds..."
  open -a Docker >/dev/null 2>&1 || open -a "Docker Desktop" >/dev/null 2>&1 || fail "Could not open Docker Desktop."
  docker_ready=false
  for _ in {1..40}; do
    if docker info >/dev/null 2>&1; then docker_ready=true; break; fi
    sleep 3
  done
  [[ "$docker_ready" == true ]] || fail "Docker Desktop did not become ready within 120 seconds. Start Docker Desktop, then retry."
fi
echo "Docker Desktop: ready."

POSTGRES_ID="$(find_container_for_port "$POSTGRES_PORT")" || fail "No existing PostgreSQL container publishes port $POSTGRES_PORT; refusing to create or recreate one."
MAILPIT_ID="$(find_container_for_port "$MAILPIT_PORT")" || fail "No existing Mailpit container publishes port $MAILPIT_PORT; refusing to create or recreate one."
pg_meta="$(verify_existing_container_mapping "$POSTGRES_ID" "$POSTGRES_PORT" postgres:17)" || fail "Existing PostgreSQL container did not pass the PostgreSQL 17 loopback mapping check."
mail_meta="$(verify_existing_container_mapping "$MAILPIT_ID" "$MAILPIT_PORT" mailpit)" || fail "Existing Mailpit container did not pass the loopback mapping check."

start_existing_container() {
  local id="$1" running
  running="$(docker inspect --format '{{.State.Running}}' "$id")"
  if [[ "$running" != true ]]; then docker start "$id" >/dev/null; fi
}
start_existing_container "$POSTGRES_ID"
start_existing_container "$MAILPIT_ID"

# Verify the disposable database identity using container metadata and the guarded local DSN.
for port in "$POSTGRES_PORT" "$MAILPIT_PORT"; do
  # The database and Mailpit ports are intentionally not part of the stale app-port cleanup.
  check_port_listener "$port" || fail "Existing container did not open its loopback port $port."
done
for attempt in {1..40}; do
  if docker exec "$POSTGRES_ID" pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then break; fi
  [[ "$attempt" != 40 ]] || fail_container "postgres" "$POSTGRES_ID" "Existing PostgreSQL container did not become healthy. No database command or migration was run."
  sleep 1
done
db_identity="$(docker exec "$POSTGRES_ID" psql --username "$db_user" --dbname "$db_name" --no-psqlrc --tuples-only --no-align --command "SELECT current_database() || '|' || current_user || '|' || current_setting('server_version_num')" 2>/dev/null || true)"
expected_db_identity="$db_name|$db_user|"
[[ "$db_identity" == "$expected_db_identity"* ]] || fail_container "postgres" "$POSTGRES_ID" "The existing PostgreSQL container did not confirm the configured disposable database, role, and PostgreSQL 17 identity. No database writes were made."
[[ "${db_identity##*|}" == 17* ]] || fail_container "postgres" "$POSTGRES_ID" "The existing database server is not PostgreSQL 17. No database writes were made."
echo "PostgreSQL identity: verified configured disposable database/role on PostgreSQL 17 (loopback mapping)."

# Stop only listeners on the user-authorized app ports. Docker-published listeners are
# stopped by container ID; Docker Desktop itself is never signaled.
for port in 3000 5050 8765; do
  stop_listeners_on_port "$port" || fail "Could not safely free requested local port $port."
done

BACKEND_LOG="$KIOSK_LOG_DIR/backend.log"
FACE_LOG="$KIOSK_LOG_DIR/face-service.log"
FRONTEND_LOG="$KIOSK_LOG_DIR/frontend.log"
: > "$BACKEND_LOG"; : > "$FACE_LOG"; : > "$FRONTEND_LOG"

nohup bash -c '
  set -a; source "$1"; set +a
  cd "$2"
  export BIOMETRICS_ENABLED=true FACE_SERVICE_MODE=local-volunteer FACE_MODEL_ARTIFACTS_CLEARED=true
  export FACE_MODELS_DIR="$2/models" ACTIVE_LIVENESS=off
  exec "$2/.venv/bin/python" -m uvicorn app.main:app --host 127.0.0.1 --port 8765
' kiosk-face "$LOCAL_ENV_FILE" "$FACE_ROOT" < /dev/null 2>&1 | nohup python3 "$LOG_MASKER" >> "$FACE_LOG" 2>&1 &
printf '%s\n' "$!" > "$KIOSK_LOG_DIR/face-service.pid"

nohup bash -c '
  set -a; source "$1"; set +a
  cd "$2"
  export NODE_ENV=development PORT=5050 NCC_LOCAL_BIND_LOOPBACK=true PRISMA_DONT_LOAD_DOTENV=1
  export FACE_SERVICE_URL=http://127.0.0.1:8765
  exec npm run dev
' kiosk-backend "$LOCAL_ENV_FILE" "$BACKEND_ROOT" < /dev/null 2>&1 | nohup python3 "$LOG_MASKER" >> "$BACKEND_LOG" 2>&1 &
printf '%s\n' "$!" > "$KIOSK_LOG_DIR/backend.pid"

nohup bash -c '
  set -a; source "$1"; set +a
  cd "$2"
  export VITE_API_BASE_URL=http://127.0.0.1:5050 VITE_PUBLIC_PREVIEW_MODE=false
  exec npm run dev -- --host 127.0.0.1 --port 3000 --strictPort
' kiosk-frontend "$FRONTEND_ENV_FILE" "$FRONTEND_ROOT" < /dev/null 2>&1 | nohup python3 "$LOG_MASKER" >> "$FRONTEND_LOG" 2>&1 &
printf '%s\n' "$!" > "$KIOSK_LOG_DIR/frontend.pid"

service_http() { local timeout=3; [[ $# -lt 2 ]] || timeout="$2"; curl -sS -o /dev/null -w '%{http_code}' --max-time "$timeout" "$1" 2>/dev/null || true; }
face_health() {
  response="$(curl -sS --max-time 8 -w $'\n%{http_code}' http://127.0.0.1:8765/health 2>/dev/null || true)"
  face_code="${response##*$'\n'}"
  face_body="${response%$'\n'*}"
  if [[ "$face_code" == 200 ]]; then face_ok=true; fi
  FACE_HEALTH_DETAIL="$(printf '%s' "$face_body" | python3 -c '
import json,sys
try:
    h=json.load(sys.stdin)
    mode=h.get("active_liveness_mode")
    mode=mode if mode in ("off","blink","random") else "missing-or-invalid"
    model=h.get("model_ready") is True
    print("model_ready=%s;active_liveness_mode=%s" % (str(model).lower(), mode))
except Exception:
    print("health JSON unavailable")
' 2>/dev/null || echo 'health JSON unavailable')"
  [[ "$face_code" == 200 && "$FACE_HEALTH_DETAIL" == 'model_ready=true;active_liveness_mode=off' ]] && face_ready=true
}
pg_ok=false; mail_ok=false; face_ok=false; face_ready=false; FACE_HEALTH_DETAIL='health not checked'; backend_ok=false; ready_ok=false; frontend_ok=false
health_deadline=$((SECONDS + 120))
while (( SECONDS < health_deadline )); do
  if [[ "$pg_ok" != true ]] && docker exec "$POSTGRES_ID" pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then pg_ok=true; fi
  if [[ "$mail_ok" != true ]] && [[ "$(service_http http://127.0.0.1:8025/ 2)" == 200 ]]; then mail_ok=true; fi
  if [[ "$face_ready" != true ]]; then face_health || true; fi
  if [[ "$backend_ok" != true ]] && [[ "$(service_http http://127.0.0.1:5050/api/health 2)" == 200 ]]; then backend_ok=true; fi
  if [[ "$ready_ok" != true ]] && [[ "$(service_http http://127.0.0.1:5050/api/health/ready 2)" == 200 ]]; then ready_ok=true; fi
  if [[ "$frontend_ok" != true ]] && [[ "$(service_http http://127.0.0.1:3000/login 2)" == 200 ]]; then frontend_ok=true; fi
  if [[ "$pg_ok$mail_ok$face_ok$face_ready$backend_ok$ready_ok$frontend_ok" == truetruetruetruetruetruetrue ]]; then break; fi
  sleep 2
done

failed=0
report_service() {
  local name="$1" ok="$2" logfile="$3" check="$4"
  if [[ "$ok" == true ]]; then echo "🟢 $name: $check passed"; return; fi
  echo "🔴 $name: health check failed" >&2
  echo "Last 20 masked log lines for $name:" >&2
  show_masked_tail "$logfile" >&2
  failed=1
}
if [[ "$pg_ok" != true ]]; then capture_container_log "$POSTGRES_ID" "$KIOSK_LOG_DIR/postgres.log"; fi
if [[ "$mail_ok" != true ]]; then capture_container_log "$MAILPIT_ID" "$KIOSK_LOG_DIR/mailpit.log"; fi
report_service "PostgreSQL 17 (existing loopback container)" "$pg_ok" "$KIOSK_LOG_DIR/postgres.log" "pg_isready + database identity"
report_service "Mailpit (existing loopback container)" "$mail_ok" "$KIOSK_LOG_DIR/mailpit.log" "HTTP 200"
report_service "Face service (/health; ACTIVE_LIVENESS=off)" "$face_ok" "$FACE_LOG" "HTTP 200"
if [[ "$face_ready" == true ]]; then
  echo "🟢 Face-service models + ACTIVE_LIVENESS=off: $FACE_HEALTH_DETAIL passed"
else
  echo "🔴 Face-service models + ACTIVE_LIVENESS=off: $FACE_HEALTH_DETAIL (requires model_ready=true and active_liveness_mode=off)" >&2
  echo "Last 20 masked log lines for face-service:" >&2
  show_masked_tail "$FACE_LOG" >&2
  failed=1
fi
report_service "Backend (/api/health)" "$backend_ok" "$BACKEND_LOG" "HTTP 200"
report_service "Backend readiness (/api/health/ready; DB SELECT 1)" "$ready_ok" "$BACKEND_LOG" "HTTP 200 + database readiness"
report_service "Frontend (/login)" "$frontend_ok" "$FRONTEND_LOG" "HTTP 200"

if [[ "$failed" != 0 ]]; then
  if [[ "$face_ok" == true && "$face_ready" != true ]]; then
    echo "Face models are NOT READY, or ACTIVE_LIVENESS is not off. Check $FACE_ROOT/models and the face-service environment; kiosk startup is blocked." >&2
  fi
  exit 1
fi
echo
echo "Local NCC kiosk is ready."
echo "Open: http://127.0.0.1:3000/login"
echo "Mailpit OTP inbox: http://127.0.0.1:8025/"
echo "Logs: $KIOSK_LOG_DIR/{frontend,backend,face-service}.log (credentials/OTP patterns masked)."
echo "Database was only health-checked; no reseed, reset, migration, or schema change was run."
