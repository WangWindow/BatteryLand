#!/usr/bin/env bash

# The three entry points share machine settings. Never execute the contents of the path file.
batteryland_configure_storage() {
  local config_root="${XDG_CONFIG_HOME:-${HOME:+$HOME/.config}}"
  local config="$config_root/batteryland/work-dir"
  if [[ ! -v BATTERYLAND_WORK_DIR && -n "$config_root" && -f "$config" ]]; then
    BATTERYLAND_WORK_DIR="$(<"$config")"
    if [[ -z "$BATTERYLAND_WORK_DIR" ]]; then
      echo "计算目录配置为空，请检查 $config。" >&2
      return 1
    fi
  fi
  if [[ -z "${BATTERYLAND_WORK_DIR:-}" ]]; then return 0; fi
  if [[ "$BATTERYLAND_WORK_DIR" != /* || ! -d "$BATTERYLAND_WORK_DIR" || ! -w "$BATTERYLAND_WORK_DIR" ]]; then
    echo 'BATTERYLAND_WORK_DIR 需要指向已有、可写的绝对目录，请检查配置与挂载。' >&2
    return 1
  fi
  export BATTERYLAND_WORK_DIR
  export TMPDIR="${TMPDIR:-$BATTERYLAND_WORK_DIR/tmp}"
  export BUN_INSTALL_CACHE_DIR="${BUN_INSTALL_CACHE_DIR:-$BATTERYLAND_WORK_DIR/bun-cache}"
  export RUFF_CACHE_DIR="${RUFF_CACHE_DIR:-$BATTERYLAND_WORK_DIR/ruff-cache}"
  if [[ "$TMPDIR" == "$BATTERYLAND_WORK_DIR/tmp" ]]; then mkdir -p -m700 -- "$TMPDIR"; fi
}
# The packaged app reads this manifest without requiring a Python installation.
batteryland_component_index() {
  if ! command -v python3 >/dev/null; then
    echo '从源码生成组件目录需要 Python 3，请安装后重试，或直接使用发行包。' >&2
    return 1
  fi
  python3 -I -B -S -X utf8 src/deeplatform/tools/component_catalog.py index --source > "$1"
}

batteryland_prepare_source() {
  if [[ ! -s src/deeplatform/tools/component_catalog.py ]]; then
    echo '缺少 DeepPlatform，请在项目根目录运行 git submodule update --init -- src/deeplatform。' >&2
    return 1
  fi
  # Respect the developer's uv configuration, including shared caches on a data volume.
  if [[ -n "${BATTERYLAND_WORK_DIR:-}" && ! -v UV_CACHE_DIR ]] && command -v uv >/dev/null; then
    if [[ "$(uv cache dir)" == "${XDG_CACHE_HOME:-${HOME:-}/.cache}/uv" ]]; then
      export UV_CACHE_DIR="$BATTERYLAND_WORK_DIR/uv-cache"
    fi
  fi
}

# Both the source cache and the standalone releases carry the same dependency lock and worker code.
batteryland_copy_compute() {
  mkdir -p -m700 -- "$1"
  tar -C src/compute --exclude=__pycache__ --exclude='*.pyc' -cf - .python-version pyproject.toml uv.lock __init__.py __main__.py process.py federation.py inference.py model_import.py analysis data \
    | tar -C "$1" -xf -
}

# deeplatform travels with the release: its source and example splits, never experiment outputs.
batteryland_copy_platform() {
  mkdir -p -m700 -- "$1"
  (
    cd src/deeplatform
    find main.py pyproject.toml README.md components configs core frame schemas tools utils \
      'datasets/batteryLife/Life labels' datasets/batteryLife/{data_split,seen_unseen_labels} \
      -type d \( -name __pycache__ -o -name .venv -o -name .git \) -prune -o \
      -type f \( -name '*.py' -o -name '*.json' -o -name '*.yaml' -o -name '*.yml' \
        -o -name pyproject.toml -o -name README.md \) -print0 \
      | LC_ALL=C sort -z | tar -cf - --null -T -
  ) | tar -C "$1" -xf -
}

# The same development version can have several distinct UI, API and compute builds.
batteryland_source_id() {
  find src scripts vite.config.ts tsconfig.json package.json bun.lock \
    -type d \( -name '.git' -o -name '__pycache__' -o -name '.venv' -o -name 'node_modules' -o -name '.ruff_cache' -o -name '.pytest_cache' \
      -o -path 'src/deeplatform/experiment' -o -path 'src/deeplatform/datasets/batteryLife/data' \) -prune -o \
    -type f ! -name '.git' ! -name '*.pyc' -print0 \
    | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1
}

if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

set -euo pipefail
batteryland_configure_storage
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [[ -x "$root/batteryland" && ! -d "$root/src" ]]; then
  exec "$root/batteryland" "$@"
fi

cd "$root"
batteryland_prepare_source
if ! command -v bun >/dev/null; then
  echo '源码启动需要 Bun，请安装 package.json 指定的版本，或直接使用发行包。' >&2
  exit 1
fi

bun install --frozen-lockfile --silent --no-progress
# A tab can request a lazy chunk long after another checkout starts. Publish immutable builds.
fingerprint="$(batteryland_source_id)"
cache="${BATTERYLAND_WORK_DIR:-$root}/build/workbench"
app="$cache/$fingerprint"

batteryland_build_ready() {
  [[ -s "$app/components.json" && -s "$app/client/index.html" && -s "$app/compute/uv.lock" &&
     -f "$app/client/.fingerprint" && "$(<"$app/client/.fingerprint")" == "$fingerprint" ]]
}

if ! batteryland_build_ready; then
  mkdir -p -m700 -- "$cache"
  stage="$(mktemp -d -- "$cache/.building.XXXXXXXX")"
  trap 'rm -r --one-file-system -- "$stage"' EXIT
  echo "正在构建 BatteryLand 工作台 (${fingerprint:0:12})…"
  batteryland_component_index "$stage/components.json"
  CI=1 bun --bun vite build --logLevel error --outDir "$stage/client"
  # Compute workers may be started on demand, well after the API loads.
  batteryland_copy_compute "$stage/compute"
  if [[ "$(batteryland_source_id)" != "$fingerprint" ]]; then
    echo '构建期间代码已更新，请重新运行 ./scripts/run.sh。' >&2
    exit 1
  fi
  printf '%s\n' "$fingerprint" > "$stage/client/.fingerprint"
  # Another launch of the same build may have published it first.
  mv -nT -- "$stage" "$app"
  if ! batteryland_build_ready; then
    echo "构建缓存不完整，请检查 $app。" >&2
    exit 1
  fi
  trap - EXIT
  if [[ -d "$stage" ]]; then rm -r --one-file-system -- "$stage"; fi
fi
exec bun src/server/main.ts "$app/client" "$app/compute" "$root/docs" "$@"
