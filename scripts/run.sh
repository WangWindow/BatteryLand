#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
ui_root="$project_root/src/batteryland_ui"
python="$project_root/.venv/bin/python"
services_only=0
auto_port=0
for argument in "$@"; do
  case "$argument" in
    --help|-h)
cat <<'HELP'
Usage: scripts/run.sh [--services-only] [--auto-port]

Start the FastAPI backend and UI. The backend coordinates training subprocesses.
Use --services-only while verifying backend HTTP contracts.
Use --auto-port to start on the next free ports when the configured ports are busy.
Paths, including relative overrides, are based on the project root.
Local settings are loaded from .env in the project root (Bash syntax).

Environment:
  BATTERYLAND_BACKEND_PORT     API port (default: 8000)
  BATTERYLAND_UI_PORT          UI port (default: 5173)
  BATTERYLAND_DATA_DIR         Data directory (default: var)
  BATTERYLAND_TRAINING_PYTHON  Training Python (default: .venv-training/bin/python)
  BATTERYLAND_BATTERYLIFE_ROOT BatteryLife source root for model features
  BATTERYLAND_SOURCE_ROOTS     JSON mapping of source aliases to existing dataset folders
  BATTERYLAND_ANALYSIS_WORKERS Parallel analysis workers (default: 4, range: 1-16)
  BATTERYLAND_MAX_JOBS_PER_GPU Concurrent training jobs per GPU (default: 1)
  BATTERYLAND_MIN_FREE_GPU_BYTES GPU free bytes required to admit a job (default: 2147483648)

The fixed /data/BatteryLife_Processed pool is indexed automatically when present.
BATTERYLAND_SOURCE_ROOTS overrides the fixed root mapping if needed.
HELP
      exit 0
      ;;
    --services-only) services_only=1 ;;
    --auto-port) auto_port=1 ;;
    *)
      printf 'Unknown argument: %s. Use --help for usage.\n' "$argument" >&2
      exit 2
      ;;
  esac
done

if [[ -f "$project_root/.env" ]]; then
  set -a
  source "$project_root/.env"
  set +a
fi
backend_port="${BATTERYLAND_BACKEND_PORT:-8000}"
ui_port="${BATTERYLAND_UI_PORT:-5173}"

# Refuse a taken port before touching the data directory. One backend owns a data
# directory, so a second instance needs other ports and its own BATTERYLAND_DATA_DIR.
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
port_owner() {
  command -v ss >/dev/null 2>&1 || return 0
  ss -ltnp 2>/dev/null | awk -v port=":$1" '$4 ~ port"$" { print $6; exit }'
}
next_free_port() {
  local port="$1"
  while port_busy "$port"; do port=$((port + 1)); done
  printf '%s' "$port"
}
busy_api=0
busy_ui=0
port_busy "$backend_port" && busy_api=1
if [[ $services_only -eq 0 ]]; then
  port_busy "$ui_port" && busy_ui=1
fi
if [[ $busy_api -eq 1 || $busy_ui -eq 1 ]]; then
  if [[ $auto_port -eq 1 ]]; then
    if [[ $busy_api -eq 1 ]]; then
      backend_port="$(next_free_port "$((backend_port + 1))")"
    fi
    if [[ $busy_ui -eq 1 ]]; then
      ui_port="$(next_free_port "$((ui_port + 1))")"
      [[ "$ui_port" == "$backend_port" ]] && ui_port="$((ui_port + 1))"
    fi
    if [[ $services_only -eq 0 ]]; then
      printf 'Configured ports are busy: using API port %s and UI port %s.\n' "$backend_port" "$ui_port"
    else
      printf 'Configured port is busy: using API port %s.\n' "$backend_port"
    fi
  else
    if [[ $busy_api -eq 1 ]]; then
      printf 'Cannot start: API port %s is already in use%s.\n' \
        "$backend_port" "$(port_owner "$backend_port" | sed 's/^/ (/; s/$/)/')" >&2
    fi
    if [[ $busy_ui -eq 1 ]]; then
      printf 'Cannot start: UI port %s is already in use%s.\n' \
        "$ui_port" "$(port_owner "$ui_port" | sed 's/^/ (/; s/$/)/')" >&2
    fi
    cat >&2 <<'HINT'
BatteryLand may already be running: open its UI, or stop that process first.
To run another instance beside it:
  ./scripts/run.sh --auto-port
  BATTERYLAND_BACKEND_PORT=8001 BATTERYLAND_UI_PORT=5174 ./scripts/run.sh
A second instance also needs its own data directory, for example
BATTERYLAND_DATA_DIR=/path/to/another/var, because one backend owns a data directory.
HINT
    exit 2
  fi
fi

if [[ ! -x "$python" ]]; then
  printf 'API environment missing. Run uv sync --locked in the project root.\n' >&2
  exit 1
fi
required_tools=(setsid od tr)
if [[ $services_only -eq 0 ]]; then
  required_tools+=(bun)
fi
for tool in "${required_tools[@]}"; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Required command not found: %s\n' "$tool" >&2
    exit 1
  fi
done
if [[ $services_only -eq 0 && ! -e "$ui_root/node_modules/.bin/vite" ]]; then
  printf 'UI dependencies missing. Run bun install --frozen-lockfile in src/batteryland_ui.\n' >&2
  exit 1
fi

cd -- "$project_root"
data_dir="${BATTERYLAND_DATA_DIR:-var}"
[[ $data_dir == /* ]] || data_dir="$project_root/$data_dir"
export BATTERYLAND_DATA_DIR="$data_dir"
export BATTERYLAND_TRAINING_PYTHON="${BATTERYLAND_TRAINING_PYTHON:-$project_root/.venv-training/bin/python}"
export VITE_PROXY_TARGET="http://127.0.0.1:$backend_port"
mkdir -p "$data_dir"
for setting in BATTERYLAND_VALIDATION_SECRET BATTERYLAND_SERVICE_TOKEN; do
  if [[ -z ${!setting:-} ]]; then
    case "$setting" in
      BATTERYLAND_VALIDATION_SECRET) secret_file="$data_dir/.validation-secret" ;;
      BATTERYLAND_SERVICE_TOKEN) secret_file="$data_dir/.service-token" ;;
    esac
    if [[ ! -s "$secret_file" ]]; then
      (umask 077; od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$secret_file")
    fi
    export "$setting=$(cat "$secret_file")"
  fi
done

pids=()
cleanup() {
  trap - EXIT
  trap '' INT TERM
  for pid in "${pids[@]}"; do
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM -- "$pid" 2>/dev/null || true
  done
  wait "${pids[@]}" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The instance runs the working tree, so say so when backend code differs from the last commit.
if pending=$(git status --porcelain -- src/batteryland pyproject.toml uv.lock 2>/dev/null) && [[ -n $pending ]]; then
  printf 'NOTE: %s backend file(s) have uncommitted changes; this instance runs the working tree, not the last commit.\n' \
    "$(printf '%s\n' "$pending" | wc -l)" >&2
fi

setsid "$python" -m batteryland.main serve \
  --data-dir "$data_dir" --host 127.0.0.1 --port "$backend_port" &
pids+=("$!")
if [[ $services_only -eq 0 ]]; then
  (
    cd -- "$ui_root"
    exec setsid bun run dev -- --host 0.0.0.0 --port "$ui_port" --strictPort
  ) &
  pids+=("$!")
fi

printf 'API: http://127.0.0.1:%s/docs\n' "$backend_port"
if [[ $services_only -eq 0 ]]; then
  printf 'UI: http://127.0.0.1:%s\n' "$ui_port"
fi
printf 'Ctrl+C stops all services.\n'
status=0
wait -n "${pids[@]}" || status=$?
exit "$status"
