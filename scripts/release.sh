#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
source ./scripts/run.sh
usage() {
  echo "用法  ./scripts/release.sh [windows|linux|all]"
  echo "默认同时生成 Windows x64 和 Linux x64 软件本体。"
  echo "提供 uv 环境管理工具，Python 与计算依赖由用户自行选择和安装。"
}
if (( $# > 1 )); then usage >&2; exit 2; fi
case "${1:-all}" in
  all|portable) targets=(windows linux) ;;
  windows|linux) targets=("$1") ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
batteryland_configure_storage
batteryland_prepare_source
if [[ "$(uname -sm)" != "Linux x86_64" ]]; then
  echo '请在 Linux x86-64 构建机上生成发行包，Windows 目标使用交叉编译。' >&2
  exit 1
fi
if [[ " ${targets[*]} " == *" windows"* ]] && ! command -v zip >/dev/null; then
  echo 'Windows 打包需要 zip，请先在构建机上安装。' >&2
  exit 1
fi
estimate=1536
bun install --frozen-lockfile --silent --no-progress
version="$(bun -p 'require("./package.json").version')"
if [[ "$version" != "$(bun -p 'require("./src/compute/pyproject.toml").project.version')" ]]; then
  echo '程序与计算包版本不一致，请核对 package.json 和 pyproject.toml。' >&2
  exit 1
fi
release_id() {
  { batteryland_source_id; find docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum; } | sha256sum | cut -d' ' -f1
}
fingerprint="$(release_id)"
build_id="${fingerprint:0:12}"
dest="${BATTERYLAND_DIST_DIR:-$PWD/dist/$build_id}"
build_root="${BATTERYLAND_WORK_DIR:-$PWD}/build"
mkdir -p -- "$build_root" "$dest"
dest="$(realpath -- "$dest")"
stage="$(mktemp -d -- "$(realpath -- "${TMPDIR:-$build_root}")/batteryland-release.XXXXXXXX")"
publish=
cleanup() {
  rm -r --one-file-system -- "$stage"
  if [[ -n "$publish" ]]; then rm -r --one-file-system -- "$publish"; fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
publish="$(mktemp -d -- "$dest/.release.XXXXXXXX")"
if (( $(df --output=avail -BM "$stage" | tail -1 | tr -d M) < estimate )); then
  echo "暂存盘空间可能不足，本次预计需要约 $estimate MiB。可用 TMPDIR 选择其他磁盘。" >&2
fi

shared="$stage/shared"
mkdir -p "$shared"
batteryland_component_index "$shared/components.json"
echo '正在构建工作台和离线手册…'
CI=1 bun --bun vite build --outDir "$shared/client" --logLevel warn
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
' > "$shared/THIRD_PARTY.txt"
printf '%s\n' "$fingerprint" > "$shared/client/.fingerprint"
bun -e 'import { Guide } from "./src/docs/library"; new Guide("docs").publish(process.argv[1])' "$shared"
lock="$(sha256sum src/compute/uv.lock | cut -d' ' -f1)"

manifest="$(sha256sum src/compute/pyproject.toml | cut -d' ' -f1)"
uv_version=0.12.3
batteryland_copy_compute "$shared/compute"
batteryland_copy_platform "$shared/deeplatform"

# Obtain the native tool directly from its hash-pinned wheel.
install_manager() {
  local platform="$1" app="$2" tool=uv digest runtime="$stage/uv-$1"
  if [[ "$platform" == windows ]]; then
    tool=uv.exe
    digest=aeafd6e02b9a8d8beb447040bfc57ab172bdf244208f7147b4f7bbc327135797
  else
    digest=1482d1462b1aecd18ee33627363fe1c63d6a194f12d40d37efc446d9e0d800a1
  fi
  if [[ ! -f "$runtime/bin/$tool" ]]; then
    printf 'uv==%s --hash=sha256:%s\n' "$uv_version" "$digest" | uv pip install --no-deps --no-build \
      --no-progress --require-hashes --target "$runtime" --link-mode copy --python-version 3.14 \
      --python-platform "$platform" -r -
  fi
  mkdir "$app/compute/tools"
  install -m 755 "$runtime/bin/$tool" "$app/compute/tools/"
  install -m 644 "$runtime/uv-$uv_version.dist-info/licenses/"LICENSE-* "$app/compute/tools/"
}

for platform in "${targets[@]}"; do
  root="$stage/$platform"
  app="$root/BatteryLand"
  mkdir "$root"
  cp -a "$shared" "$app"
  archive="BatteryLand-$version-$platform-x64"
  echo "正在打包 $platform…"
  if [[ "$platform" == windows ]]; then
    binary=BatteryLand.exe
    archive+=".zip"
  else
    binary=batteryland
    install -Dm 755 scripts/run.sh "$app/scripts/run.sh"
    archive+=".tar.gz"
  fi
  bun build --compile --target="bun-$platform-x64" --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
    --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define "BATTERYLAND_BUILD_ID=\"$build_id\"" \
    src/server/main.ts --outfile "$app/$binary"
  install_manager "$platform" "$app"
  printf '{"version":"%s","buildId":"%s","target":"%s-x64","runtime":"standalone","bun":"%s","uv":"%s","lockSha256":"%s","manifestSha256":"%s"}\n' \
    "$version" "$build_id" "$platform" "$(bun --version)" "$uv_version" "$lock" "$manifest" > "$app/version.json"
  echo "正在压缩 $archive…"
  if [[ "$platform" == windows ]]; then
    (cd "$root" && zip -q -r "$publish/$archive" BatteryLand)
  else
    tar -C "$root" -cf - BatteryLand | gzip -1 > "$publish/$archive"
  fi
  (cd "$publish" && sha256sum "$archive" > "$archive.sha256")
done

# Publish only when every requested archive and checksum belongs to this build.
if [[ "$(release_id)" != "$fingerprint" ]]; then
  echo "构建期间源码已变更，请重新打包。" >&2
  exit 1
fi
for file in "$publish"/*; do mv -fT -- "$file" "$dest/${file##*/}"; done
printf '已生成发行包与 SHA-256 校验文件，目录为 %s\n' "$dest"
