#!/usr/bin/env bash
# Shared local-only helpers for kiosk-start.sh and kiosk-stop.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEFAULT_LOCAL_WORKTREE="/Users/syedabrarahmed/.codex/worktrees/ncc-face-attendance-integration-20261205"
FACE_SERVICE_WORKTREE="${NCC_FACE_SERVICE_WORKTREE:-$DEFAULT_LOCAL_WORKTREE}"
LOCAL_ENV_FILE="${NCC_LOCAL_ENV_FILE:-$FACE_SERVICE_WORKTREE/.env.local}"
FRONTEND_ENV_FILE="${NCC_FRONTEND_ENV_FILE:-$FACE_SERVICE_WORKTREE/frontend/.env.local}"
KIOSK_TMP_DIR="${TMPDIR:-/tmp}"
KIOSK_LOG_DIR="${NCC_KIOSK_LOG_DIR:-${KIOSK_TMP_DIR%/}/ncc-kiosk-${USER:-local}}"
LOG_MASKER="$SCRIPT_DIR/mask-log-stream.py"

mkdir -p "$KIOSK_LOG_DIR"

redact_stream() {
  python3 "$LOG_MASKER"
}

show_masked_tail() {
  local logfile="$1"
  if [[ -r "$logfile" ]]; then
    tail -n 20 "$logfile" | redact_stream
  else
    echo "(No readable service log was created.)"
  fi
}

port_listener_pids() {
  lsof -nP -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | sort -u || true
}

docker_container_ids() {
  docker ps -aq 2>/dev/null || true
}

stop_docker_publishers_for_port() {
  local port="$1" id bindings name running
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    bindings="$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id" 2>/dev/null || true)"
    if [[ "$bindings" == *"\"HostPort\":\"$port\""* ]]; then
      running="$(docker inspect --format '{{.State.Running}}' "$id" 2>/dev/null || true)"
      [[ "$running" == true ]] || continue
      name="$(docker inspect --format '{{.Name}}' "$id" 2>/dev/null | sed 's#^/##' || echo "$id")"
      echo "Stopping Docker container publishing requested port $port: $name"
      docker stop --time 5 "$id" >/dev/null
    fi
  done < <(docker_container_ids)
}

stop_listeners_on_port() {
  local port="$1" pid comm attempt
  stop_docker_publishers_for_port "$port"
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    comm="$(ps -p "$pid" -o comm= 2>/dev/null | tr -d '\n' || true)"
    case "$comm" in
      *com.docker*|*Docker*|*vpnkit*)
        echo "ERROR: Docker still owns port $port after stopping its publishing container; leaving the Docker process untouched." >&2
        return 1
        ;;
    esac
    echo "Stopping listener on port $port (PID $pid)."
    kill -TERM "$pid" 2>/dev/null || true
    for attempt in {1..20}; do
      if ! kill -0 "$pid" 2>/dev/null || ! lsof -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        break
      fi
      sleep 0.25
    done
    if kill -0 "$pid" 2>/dev/null && lsof -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done < <(port_listener_pids "$port")
  if [[ -n "$(port_listener_pids "$port")" ]]; then
    echo "ERROR: port $port is still occupied." >&2
    return 1
  fi
}

find_container_for_port() {
  local port="$1" id bindings
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    bindings="$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id" 2>/dev/null || true)"
    if [[ "$bindings" == *"\"HostPort\":\"$port\""* ]]; then
      printf '%s\n' "$id"
      return 0
    fi
  done < <(docker_container_ids)
  return 1
}

verify_existing_container_mapping() {
  local id="$1" host_port="$2" expected_image_fragment="$3" json
  json="$(docker inspect --format '{{json .}}' "$id" | python3 -c '
import json,sys
x=json.load(sys.stdin)
ports=x.get("HostConfig",{}).get("PortBindings") or {}
image=x.get("Config",{}).get("Image","")
matches=[]
for bindings in ports.values():
    for binding in bindings or []:
        if binding.get("HostPort")==sys.argv[1]:
            matches.append(binding.get("HostIp",""))
print("|".join([image, ",".join(matches), str(x.get("State",{}).get("Running",False)).lower(), x.get("Name","").lstrip("/")]))
' "$host_port")"
  local image remainder host_ips state_and_name state
  image="${json%%|*}"
  remainder="${json#*|}"
  host_ips="${remainder%%|*}"
  state_and_name="${remainder#*|}"
  state="${state_and_name%%|*}"
  if [[ "$image" != *"$expected_image_fragment"* ]]; then
    echo "The existing container mapped to port $host_port is not the expected $expected_image_fragment image." >&2
    return 1
  fi
  if [[ "$host_ips" != *"127.0.0.1"* ]]; then
    echo "The existing container mapped to port $host_port is not loopback-bound." >&2
    return 1
  fi
  printf '%s|%s\n' "$image" "$state"
}

capture_container_log() {
  local id="$1" logfile="$2"
  docker logs --tail 20 "$id" 2>&1 | redact_stream > "$logfile" || true
}

wait_http_200() {
  local url="$1" attempts="${2:-40}" attempt code
  for ((attempt=1; attempt<=attempts; attempt++)); do
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "$url" 2>/dev/null || true)"
    [[ "$code" == 200 ]] && return 0
    sleep 3
  done
  return 1
}

check_port_listener() {
  [[ -n "$(port_listener_pids "$1")" ]]
}

fail_container() {
  local name="$1" id="$2" message="$3" logfile="$KIOSK_LOG_DIR/${name}.log"
  echo "ERROR: $message" >&2
  if [[ -n "$id" ]]; then capture_container_log "$id" "$logfile"; fi
  echo "Last 20 masked log lines for $name:" >&2
  show_masked_tail "$logfile" >&2
  exit 1
}
