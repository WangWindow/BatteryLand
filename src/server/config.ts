import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { version } from "../../package.json"
import type { Distribution } from "../contracts/http/data"
import { proxyAccess } from "./access"
import { overlaps } from "./storage/paths"

// Inlined only in standalone executables by scripts/release.sh.
declare const BATTERYLAND_BUILD_ID: string

export interface Config {
  port: number
  proxy: ReturnType<typeof proxyAccess>
  distribution: Distribution
  clientDir: string
  docsDir: string
  computeDir: string
  /** deeplatform 的目录：源码运行时是仓库内的子模块，发行包内是随包的副本。 */
  platformDir: string
  dataDir: string
  workDir: string
  suggestedPath: string | null
  version: string
  buildId: string
}

/** Avoid mixing an executable with assets or a dependency lock from a different release. */
function distributionOf(home: string, buildId: string): Distribution {
  if (typeof BATTERYLAND_BUILD_ID === "undefined") return "source"
  try {
    const info = JSON.parse(readFileSync(join(home, "version.json"), "utf8"))
    const digest = (file: string) =>
      new Bun.CryptoHasher("sha256").update(readFileSync(join(home, "compute", file))).digest("hex")
    const windows = process.platform === "win32"
    if (
      buildId === BATTERYLAND_BUILD_ID &&
      info.buildId === buildId &&
      info.version === version &&
      info.target === (windows ? "windows-x64" : "linux-x64") &&
      info.lockSha256 === digest("uv.lock") &&
      info.manifestSha256 === digest("pyproject.toml") &&
      info.runtime === "standalone"
    )
      return info.runtime
  } catch {
    // Missing and malformed manifests both require a fresh extraction.
  }
  throw new Error("工作台资源或计算依赖与程序版本不一致，请将发行包完整解压到新目录。")
}

/** Keep caches and interpreter registrations tied to a single locked data directory. */
function runtimeDirectory(dataDir: string, root?: string) {
  if (!root) return dataDir
  if (!isAbsolute(root) || !existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error("BATTERYLAND_WORK_DIR 需要指向已挂载的可写绝对目录。")
  }
  const key = new Bun.CryptoHasher("sha256").update(dataDir).digest("hex").slice(0, 32)
  const runtime = join(realpathSync(root), "runtime")
  const dir = join(runtime, key)
  if (overlaps(dir, dataDir)) throw new Error("计算目录与持久目录不能互相嵌套。")
  for (const path of [runtime, dir]) {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    if (realpathSync(path) !== path) throw new Error("计算目录内不能使用符号链接。")
  }
  return dir
}

/** Respect explicit storage settings. A missing mount must not cause fallback to the home directory. */
export function loadConfig(): Config {
  const env = process.env
  const windows = process.platform === "win32"
  const home = dirname(process.execPath)
  const packaged = typeof BATTERYLAND_BUILD_ID !== "undefined"
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: !packaged,
    options: { allow: { type: "string", multiple: true } },
  })
  const proxy = proxyAccess(values.allow ?? env.BATTERYLAND_ALLOWED_ORIGINS?.split(",") ?? [])
  const portText = env.BATTERYLAND_PORT ?? env.BATTERYLAND_BACKEND_PORT ?? "8000"
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) {
    throw new Error("BATTERYLAND_PORT 应为 1 到 65535 的端口号，或设为 0 自动选择。")
  }

  // Explorer and shortcuts can start the executable in a completely different working directory.
  const [client, compute, docs, platform] = positionals
  const clientDir = packaged ? join(home, "client") : resolve(client ?? "build/client")
  const computeDir = packaged ? join(home, "compute") : resolve(compute ?? "src/compute")
  const platformDir = packaged ? join(home, "deeplatform") : resolve(platform ?? "src/deeplatform")
  const docsDir = packaged ? join(home, "docs") : resolve(docs ?? "docs")
  if (!existsSync(join(platformDir, "main.py")))
    throw new Error(
      `找不到 deeplatform：${join(platformDir, "main.py")}。实验由 deeplatform 执行，请核对发行包或子模块。`,
    )
  if (!existsSync(join(clientDir, "index.html")) || !existsSync(join(clientDir, ".fingerprint")))
    throw new Error(
      windows || packaged
        ? "找不到工作台资源，请完整解压发行包后启动。"
        : "找不到工作台资源，请使用 ./scripts/run.sh 启动。",
    )

  const buildId = readFileSync(join(clientDir, ".fingerprint"), "utf8").trim().slice(0, 12)
  const distribution = distributionOf(home, buildId)
  const defaultData = windows
    ? join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "BatteryLand")
    : join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "batteryland")
  const dataDir = resolve(env.BATTERYLAND_DATA_DIR || defaultData)
  if (env.BATTERYLAND_DATA_DIR) {
    if (!existsSync(dataDir) || !statSync(dataDir).isDirectory()) {
      const hint =
        !windows && env.BATTERYLAND_DATA_DIR === "var"
          ? "如需使用默认用户库，可运行 env -u BATTERYLAND_DATA_DIR ./scripts/run.sh。"
          : "如需使用默认用户库，请取消 BATTERYLAND_DATA_DIR 设置后重启。"
      throw new Error(`找不到指定的持久目录 ${dataDir}。请核对挂载，首次使用请先创建目录。${hint}`)
    }
  } else {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  }
  const defaultDataset = "/data/BatteryLife_Processed"
  const suggestedPath = env.BATTERYLAND_DATASET_ROOT || (!windows && existsSync(defaultDataset) ? defaultDataset : null)
  const canonicalDataDir = realpathSync(dataDir)
  const workDir = runtimeDirectory(canonicalDataDir, env.BATTERYLAND_WORK_DIR)
  const temp = join(workDir, "tmp")
  mkdirSync(temp, { recursive: true, mode: 0o700 })
  if (realpathSync(temp) !== temp) throw new Error("计算临时目录不能使用符号链接。")
  if (
    suggestedPath &&
    existsSync(suggestedPath) &&
    [canonicalDataDir, workDir].some((dir) => overlaps(realpathSync(suggestedPath), dir))
  ) {
    throw new Error("持久目录、计算目录与 BatteryLife 数据源必须互相独立，请检查启动配置。")
  }
  for (const subdir of ["state", "logs"]) {
    const path = join(canonicalDataDir, subdir)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    if (realpathSync(path) !== path) throw new Error(`持久目录内的 ${subdir} 不能是符号链接。`)
  }

  return {
    port: Number(portText),
    proxy,
    clientDir,
    docsDir,
    distribution,
    computeDir,
    platformDir,
    dataDir: canonicalDataDir,
    workDir,
    suggestedPath,
    version,
    buildId,
  }
}
