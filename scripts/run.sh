#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
ui_root="$project_root/src/batteryland_ui"
python="$project_root/.venv/bin/python"
services_only=0
auto_port=0
doctor=0
dev=0
no_build=0
force_rebuild=0
for argument in "$@"; do
  case "$argument" in
    --help|-h)
cat <<'HELP'
Usage: scripts/run.sh [--dev] [--no-build] [--rebuild] [--services-only] [--auto-port] [--doctor]

Start the FastAPI backend, which also serves the built UI at the API address
(default http://<host>:8000/). The backend coordinates training subprocesses.
The first production start builds the UI when it is missing or older than the UI
sources, public files and build configuration.
Use --dev to run the Vite development server beside the API (development and the
end-to-end tests); it uses BATTERYLAND_UI_HOST:BATTERYLAND_UI_PORT.
Use --services-only while verifying backend HTTP contracts; it starts only the API
and serves an existing UI build when there is one.
Use --no-build to start without building the UI.
Use --rebuild to force a UI build even when the entry page looks current.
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
  BATTERYLAND_BACKEND_HOST     API and UI host (default: 0.0.0.0)
  BATTERYLAND_BACKEND_PORT     API and UI port (default: 8000)
  BATTERYLAND_UI_DIST          Built UI directory (default: src/batteryland_ui/dist)
  BATTERYLAND_UI_HOST          Vite host for --dev only (default: 0.0.0.0)
  BATTERYLAND_UI_PORT          Vite port for --dev only (default: 5173)

The fixed /data/BatteryLife_Processed pool is indexed when BATTERYLAND_DATASET_ROOTS
or BATTERYLAND_SOURCE_ROOTS is not configured.
HELP
      exit 0
      ;;
    --dev) dev=1 ;;
    --no-build) no_build=1 ;;
    --rebuild) force_rebuild=1 ;;
    --services-only) services_only=1 ;;
    --auto-port) auto_port=1 ;;
    --doctor) doctor=1 ;;
    *)
      printf 'Unknown argument: %s. Use --help for usage.\n' "$argument" >&2
      exit 2
      ;;
  esac
done

if [[ $no_build -eq 1 && $force_rebuild -eq 1 ]]; then
  printf 'Use either --no-build or --rebuild, not both.\n' >&2
  exit 2
fi

if [[ ! -x "$python" ]]; then
  printf 'API environment missing. Run uv sync --locked in the project root.\n' >&2
  exit 1
fi

env_file="${BATTERYLAND_ENV_FILE:-$project_root/.env}"
[[ $env_file == /* ]] || env_file="$project_root/$env_file"
export BATTERYLAND_ENV_FILE="$env_file"

# Remember whether the caller set these before the file is read so the one-time
# address migration below only ever rewrites values that came from .env.
backend_host_from_environment=0
ui_host_from_environment=0
ui_dist_from_environment=0
[[ -n ${BATTERYLAND_BACKEND_HOST+x} ]] && backend_host_from_environment=1
[[ -n ${BATTERYLAND_UI_HOST+x} ]] && ui_host_from_environment=1
[[ -n ${BATTERYLAND_UI_DIST+x} ]] && ui_dist_from_environment=1

# First run: create .env from the committed example instead of hiding defaults in
# this script. A malformed example aborts before anything starts.
if [[ ! -f "$env_file" ]]; then
  "$python" -m batteryland.app.env_file --ensure \
    --file "$env_file" --example "$project_root/.env.example"
fi

if [[ $doctor -eq 1 ]]; then
  # Doctor loads the file itself so it can report whether each value came from the
  # environment, from .env, or from a default.
  cd -- "$project_root"
  exec "$python" -m batteryland.app.main doctor
fi

# Read the file through the shared parser; never source or execute it. Real
# environment variables already set by the caller take precedence.
env_dump="$(mktemp "${TMPDIR:-/tmp}/batteryland-env.XXXXXX")"
if ! "$python" -m batteryland.app.env_file --export-null --file "$env_file" > "$env_dump"; then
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

# The earlier launcher bound the API to loopback and the UI to every interface.
# Production now serves the UI from the API port, so keep the network visibility
# the operator already had: bind the API where the UI was and make that one-time
# change visible in .env instead of silently leaving a loopback-only default.
if [[ $dev -eq 0 && $backend_host_from_environment -eq 0 && $ui_host_from_environment -eq 0 ]]; then
  file_backend_host="$("$python" -m batteryland.app.env_file \
    --get BATTERYLAND_BACKEND_HOST --file "$env_file")"
  file_ui_host="$("$python" -m batteryland.app.env_file \
    --get BATTERYLAND_UI_HOST --file "$env_file")"
  if [[ $file_backend_host == 127.0.0.1 && $file_ui_host == 0.0.0.0 ]]; then
    printf 'Notice: the UI moved from UI port %s to API port %s; it is now served at http://%s:%s/.\n' \
      "$ui_port" "$backend_port" "$file_ui_host" "$backend_port"
    printf 'Updating the old API/UI address pair in %s.\n' "$env_file"
    "$python" -m batteryland.app.env_file --update --file "$env_file" \
      --set "BATTERYLAND_BACKEND_HOST=$file_ui_host" \
      --set "BATTERYLAND_UI_HOST=$file_ui_host"
    backend_host="$file_ui_host"
    export BATTERYLAND_BACKEND_HOST="$backend_host"
    export BATTERYLAND_UI_HOST="$file_ui_host"
  fi
fi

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
if [[ $dev -eq 1 ]]; then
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
    if [[ $dev -eq 1 ]]; then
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
if [[ $dev -eq 1 ]]; then
  required_tools+=(bun)
fi
for tool in "${required_tools[@]}"; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Required command not found: %s\n' "$tool" >&2
    exit 1
  fi
done
if [[ $dev -eq 1 && ! -e "$ui_root/node_modules/.bin/vite" ]]; then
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
preflight_arguments=()
[[ $dev -eq 1 ]] && preflight_arguments+=(--dev)
"$python" -m batteryland.app.main preflight "${preflight_arguments[@]}"

# Resolve BATTERYLAND_UI_DIST the same way the settings do: a default is already
# absolute, an environment value is relative to the working directory, and a
# file value is relative to the .env file.
ui_dist="${BATTERYLAND_UI_DIST:-$ui_root/dist}"
[[ $ui_dist == "~"* ]] && ui_dist="${HOME}${ui_dist:1}"
if [[ $ui_dist != /* ]]; then
  if [[ $ui_dist_from_environment -eq 1 ]]; then
    ui_dist="$project_root/$ui_dist"
  else
    ui_dist="$(dirname -- "$env_file")/$ui_dist"
  fi
fi
ui_entry="$ui_dist/index.html"
ui_build_needed=0
if [[ $dev -eq 0 ]]; then
  if [[ $force_rebuild -eq 1 ]]; then
    ui_build_needed=1
  elif [[ $services_only -eq 0 ]]; then
    if [[ ! -f "$ui_entry" ]]; then
      ui_build_needed=1
    else
      # A cheap modification-time check: any newer source, public or build-config
      # file means the entry page no longer describes the current UI.
      ui_inputs=()
      for candidate in \
        "$ui_root/src" "$ui_root/public" \
        "$ui_root/index.html" "$ui_root/vite.config.ts" "$ui_root/vite.config.js" \
        "$ui_root/package.json" "$ui_root/tsconfig.json" \
        "$ui_root/tsconfig.app.json" "$ui_root/tsconfig.node.json" "$ui_root/bun.lock"; do
        [[ -e $candidate ]] && ui_inputs+=("$candidate")
      done
      if [[ ${#ui_inputs[@]} -gt 0 ]] && [[ -n "$(
        find "${ui_inputs[@]}" -type f -newer "$ui_entry" -print -quit 2>/dev/null
      )" ]]; then
        ui_build_needed=1
      fi
    fi
  fi
fi
if [[ $ui_build_needed -eq 1 && $no_build -eq 1 ]]; then
  printf 'Skipping the UI build because --no-build was given.\n'
  ui_build_needed=0
fi
if [[ $ui_build_needed -eq 1 ]]; then
  if ! command -v bun >/dev/null 2>&1; then
    printf 'Cannot build the UI: bun is not installed.\n' >&2
    exit 1
  fi
  if [[ ! -e "$ui_root/node_modules/.bin/vite" ]]; then
    printf 'UI dependencies missing. Run bun install --frozen-lockfile in src/batteryland_ui.\n' >&2
    exit 1
  fi
  printf 'Building the UI into %s...\n' "$ui_dist"
  ( cd -- "$ui_root" && bun run build )
  if [[ ! -f "$ui_entry" ]]; then
    printf 'The UI build did not produce %s.\n' "$ui_entry" >&2
    exit 1
  fi
fi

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

setsid "$python" -m batteryland.app.main serve \
  --data-dir "$data_dir" --host "$backend_host" --port "$backend_port" &
pids+=("$!")
if [[ $dev -eq 1 ]]; then
  (
    cd -- "$ui_root"
    exec setsid bun run dev -- --host "$ui_host" --port "$ui_port" --strictPort
  ) &
  pids+=("$!")
fi

printf 'API: http://%s:%s/docs\n' "$backend_host" "$backend_port"
if [[ $dev -eq 1 ]]; then
  printf 'UI: http://%s:%s\n' "$ui_host" "$ui_port"
elif [[ $services_only -eq 0 ]]; then
  printf 'UI: http://%s:%s/\n' "$backend_host" "$backend_port"
fi
printf 'Ctrl+C stops all services.\n'
status=0
wait -n "${pids[@]}" || status=$?
exit "$status"
