#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/kiosk-common.sh"

if [[ "$#" -gt 1 || ( "$#" -eq 1 && "$1" != "--containers" ) ]]; then
  echo "Usage: $0 [--containers]" >&2
  exit 2
fi

stop_listeners_on_port 3000
stop_listeners_on_port 5050
stop_listeners_on_port 8765
echo "Stopped local frontend, backend, and face-service listeners. Docker containers and data volumes were left running."

if [[ "${1:-}" == "--containers" ]]; then
  command -v docker >/dev/null 2>&1 || { echo "Docker is not available; application services are stopped." >&2; exit 1; }
  for entry in "55432|postgres:17" "8025|mailpit"; do
    port="${entry%%|*}"
    expected_image="${entry#*|}"
    id="$(find_container_for_port "$port" || true)"
    if [[ -n "$id" ]]; then
      verify_existing_container_mapping "$id" "$port" "$expected_image" >/dev/null || { echo "Refusing to stop unexpected or non-loopback container on port $port." >&2; exit 1; }
      name="$(docker inspect --format '{{.Name}}' "$id" | sed 's#^/##')"
      if [[ "$(docker inspect --format '{{.State.Running}}' "$id")" == true ]]; then
        echo "Stopping existing container on loopback port $port: $name (data volume retained)."
        docker stop --time 5 "$id" >/dev/null
      fi
    fi
  done
fi
