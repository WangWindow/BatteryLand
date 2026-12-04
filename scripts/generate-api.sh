#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
uv run --locked python -m batteryland.api.openapi |
  bun src/batteryland_ui/node_modules/openapi-typescript/bin/cli.js \
    -o src/batteryland_ui/src/api/schema.ts "$@"
