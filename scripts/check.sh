#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
source ./scripts/run.sh
batteryland_configure_storage
batteryland_prepare_source
batteryland_component_index /dev/null
for script in scripts/run.sh scripts/release.sh scripts/check.sh; do
  bash -n "$script"
done
bun install --frozen-lockfile --silent --no-progress
bun --bun biome check package.json tsconfig.json vite.config.ts src
bun --bun tsc --project src/server
bun --bun tsc --project src/client
# Validate the live manual without writing to the source directory.
bun -e 'import { Guide } from "./src/docs/library"; new Guide("docs").manual()'
bun -e 'import { build } from "vite"; await build({ logLevel: "error", build: { write: false } })'
uv lock --project src/compute --check
ruff format --check src/compute
ruff check src/compute
