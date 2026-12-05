#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
ui_root="$project_root/src/batteryland_ui"
python="$project_root/.venv/bin/python"
services_only=0
auto_port=0
doctor=0
for argument in "$@"; do
  case "$argument" in
    --help|-h)
cat <<'HELP'
Usage: scripts/run.sh [--services-only] [--auto-port] [--doctor]

Start the FastAPI backend and UI. The backend coordinates training subprocesses.
Use --services-only while verifying backend HTTP contracts.
Use --auto-port to start on the next free ports when the configured ports are busy.
Use --doctor to print resolved locations and deployment checks without starting.

Settings are read from .env in the project root (or BATTERYLAND_ENV_FILE). The file
uses plain KEY=VALUE lines; # starts a comment, surrounding quotes are optional,
nothing is expanded or executed. A real environment variable wins over the file.
The first run creates .env from .env.example when it is missing.

Environment:
  BATTERYLAND_ENV_FILE         Alternative .env path
  BATTERYLAND_DATA_DIR         Data directory (default: var)
  BATTERYLAND_DATASET_ROOTS    Comma-separated dataset roots; alias from folder name
  BATTERYLAND_SOURCE_ROOTS     JSON mapping of aliases to dataset folders (advanced)
  BATTERYLAND_PROVIDER_ROOT    DeepPlatform checkout (default: src/deeplatform)
  BATTERYLAND_TRAINING_PYTHON  Training Python (default: .venv-training/bin/python)
  BATTERYLAND_BACKEND_HOST     API host (default: 127.0.0.1)
  BATTERYLAND_BACKEND_PORT     API port (default: 8000)
  BATTERYLAND_UI_HOST          UI host (default: 0.0.0.0)
  BATTERYLAND_UI_PORT          UI port (default: 5173)

The fixed /data/BatteryLife_Processed pool is indexed when BATTERYLAND_DATASET_ROOTS
or BATTERYLAND_SOURCE_ROOTS is not configured.
HELP
      exit 0
      ;;
    --services-only) services_only=1 ;;
    --auto-port) auto_port=1 ;;
    --doctor) doctor=1 ;;
    *)
      printf 'Unknown argument: %s. Use --help for usage.\n' "$argument" >&2
      exit 2
      ;;
  esac
done

if [[ ! -x "$python" ]]; then
  printf 'API environment missing. Run uv sync --locked in the project root.\n' >&2
  exit 1
fi

env_file="${BATTERYLAND_ENV_FILE:-$project_root/.env}"
[[ $env_file == /* ]] || env_file="$project_root/$env_file"
export BATTERYLAND_ENV_FILE="$env_file"

# First run: create .env from the committed example instead of hiding defaults in
# this script. A malformed example aborts before anything starts.
if [[ ! -f "$env_file" ]]; then
  "$python" -m batteryland.env_file --ensure \
    --file "$env_file" --example "$project_root/.env.example"
fi

if [[ $doctor -eq 1 ]]; then
  # Doctor loads the file itself so it can report whether each value came from the
  # environment, from .env, or from a default.
  cd -- "$project_root"
  exec "$python" -m batteryland.main doctor
fi

# Read the file through the shared parser; never source or execute it. Real
# environment variables already set by the caller take precedence.
env_dump="$(mktemp "${TMPDIR:-/tmp}/batteryland-env.XXXXXX")"
if ! "$python" -m batteryland.env_file --export-null --file "$env_file" > "$env_dump"; then
  rm -f "$env_dump"
  exit 1
fi
while IFS= read -r -d '' key; do
  IFS= read -r -d '' value || break
  if [[ -z ${!key+x} ]]; then
    export "$key=$value"
  fi
done < "$env_dump"
rm -f "$env_dump"

backend_host="${BATTERYLAND_BACKEND_HOST:-127.0.0.1}"
backend_port="${BATTERYLAND_BACKEND_PORT:-8000}"
ui_host="${BATTERYLAND_UI_HOST:-0.0.0.0}"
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
training_python="${BATTERYLAND_TRAINING_PYTHON:-$project_root/.venv-training/bin/python}"
[[ $training_python == /* ]] || training_python="$project_root/$training_python"
export BATTERYLAND_TRAINING_PYTHON="$training_python"
export VITE_PROXY_TARGET="http://127.0.0.1:$backend_port"

# Print effective locations and stop on a missing dataset root or unusable data
# directory before creating state or launching a service.
"$python" -m batteryland.main preflight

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
  --data-dir "$data_dir" --host "$backend_host" --port "$backend_port" &
pids+=("$!")
if [[ $services_only -eq 0 ]]; then
  (
    cd -- "$ui_root"
    exec setsid bun run dev -- --host "$ui_host" --port "$ui_port" --strictPort
  ) &
  pids+=("$!")
fi

printf 'API: http://%s:%s/docs\n' "$backend_host" "$backend_port"
if [[ $services_only -eq 0 ]]; then
  printf 'UI: http://%s:%s\n' "$ui_host" "$ui_port"
fi
printf 'Ctrl+C stops all services.\n'
status=0
wait -n "${pids[@]}" || status=$?
exit "$status"
