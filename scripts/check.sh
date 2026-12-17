#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
for script in scripts/run.sh scripts/release.sh scripts/check.sh; do
  bash -n "$script"
done
bun install --frozen-lockfile --silent
bun --bun biome check package.json tsconfig.json vite.config.ts src
bun --bun tsc --project src/server
bun --bun tsc --project src/client
