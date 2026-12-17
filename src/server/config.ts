import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { version } from "../../package.json"
import { overlaps } from "./storage/paths"

export interface Config {
  port: number
  clientDir: string
  dataDir: string
  suggestedPath: string | null
  version: string
}

/** Respect explicit storage settings. A missing mount must not cause fallback to the home directory. */
export function loadConfig(): Config {
  const env = process.env
  const portText = env.BATTERYLAND_PORT ?? env.BATTERYLAND_BACKEND_PORT ?? "8000"
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) {
    throw new Error("BATTERYLAND_PORT 应为 1 到 65535 的端口号，或设为 0 自动选择。")
  }

  const clientDir = resolve(process.argv[2] ?? "build/client")
  if (!existsSync(join(clientDir, "index.html"))) throw new Error("找不到工作台资源，请使用 ./scripts/run.sh 启动。")

  const dataHome = env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  const dataDir = resolve(env.BATTERYLAND_DATA_DIR || join(dataHome, "batteryland"))
  if (env.BATTERYLAND_DATA_DIR) {
    if (!existsSync(dataDir) || !statSync(dataDir).isDirectory()) {
      throw new Error(`找不到指定的持久目录 ${dataDir}。请核对挂载状态，首次使用请先创建该目录。`)
    }
  } else {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  }
  const defaultDataset = "/data/BatteryLife_Processed"
  const suggestedPath = env.BATTERYLAND_DATASET_ROOT || (existsSync(defaultDataset) ? defaultDataset : null)
  const canonicalDataDir = realpathSync(dataDir)
  if (suggestedPath && existsSync(suggestedPath) && overlaps(realpathSync(suggestedPath), canonicalDataDir)) {
    throw new Error("持久目录和 BatteryLife 数据源必须互相独立，请检查启动配置。")
  }
  for (const subdir of ["state", "logs"]) {
    mkdirSync(join(dataDir, subdir), { recursive: true, mode: 0o700 })
  }

  return {
    port: Number(portText),
    clientDir,
    dataDir: canonicalDataDir,
    suggestedPath,
    version,
  }
}
