#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
bun install --frozen-lockfile --silent
version="$(bun -p 'require("./package.json").version')"
archive="BatteryLand-$version-linux-x64.tar.gz"
mkdir -p build dist
stage="$(mktemp -d build/release.XXXXXXXX)"
trap 'rm -r --one-file-system -- "$stage"' EXIT
app="$stage/BatteryLand"
mkdir -p "$app/scripts"

bun --bun vite build --outDir "$PWD/$app/client" --logLevel warn
# Some packages ship both LICENSE and a licenses/ directory. Include files only.
bun pm licenses --prod --json | bun -e '
  import { readdirSync, readFileSync } from "node:fs"
  const packages = Object.values(await Bun.stdin.json()).flat()
  for (const pkg of packages) {
    console.log("\n##", pkg.name, pkg.versions.join(", "), pkg.license, pkg.homepage ?? "")
    const files = new Set()
    for (const dir of pkg.paths) {
      for (const item of readdirSync(dir, { withFileTypes:true })) {
        if (item.isFile() && /^(licen[sc]e|notice|copyright|thirdparty|copying)/i.test(item.name)) {
          files.add(readFileSync(dir + "/" + item.name, "utf8").trim())
        }
      }
    }
    for (const text of files) console.log(text)
  }
' > "$app/THIRD_PARTY.txt"
bun build --compile --target=bun-linux-x64 --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  src/server/main.ts --outfile "$app/batteryland"
install -m 755 scripts/run.sh "$app/scripts/run.sh"
install -m 644 docs/tutorial/index.md "$app/README.md"
printf '{"version":"%s","target":"linux-x64","bun":"%s"}\n' "$version" "$(bun --version)" > "$app/version.json"
tar -C "$stage" -czf "$stage/$archive" BatteryLand
mv -- "$stage/$archive" "dist/$archive"
(cd dist && sha256sum "$archive" > "$archive.sha256")
printf '已生成 dist/%s 和校验文件。\n' "$archive"
