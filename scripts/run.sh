#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [[ -x "$root/batteryland" && -f "$root/version.json" ]]; then
  exec "$root/batteryland" "$root/client"
fi

cd "$root"
if ! command -v bun >/dev/null; then
  echo '源码启动需要 Bun，请安装 package.json 指定的版本，或直接使用发行包。' >&2
  exit 1
fi

bun install --frozen-lockfile --silent
index=build/client/index.html
if [[ ! -f "$index" ]] || [[ -n "$(find src/client src/contracts vite.config.ts tsconfig.json package.json bun.lock \
    -newer "$index" -print -quit)" ]]; then
  echo '正在构建 BatteryLand 工作台…'
  bun --bun vite build --logLevel error
fi
exec bun src/server/main.ts "$root/build/client"
