import type { Database } from "bun:sqlite"
import { realpath, rm } from "node:fs/promises"
import type { SystemLog } from "../logs"
import { assetPath } from "../models/catalog"
import { runDirectory, weightDirectory } from "./artifacts"

interface Pending {
  kind: "model" | "run" | "weight"
  id: string
}

/** Reclaim only a specific managed directory after its transaction committed. Never follow a replacement link. */
export async function reclaim(db: Database, dataDir: string, logs: SystemLog, { kind, id }: Pending) {
  const path =
    kind === "run"
      ? runDirectory(dataDir, id)
      : kind === "weight"
        ? weightDirectory(dataDir, id)
        : assetPath(dataDir, id)
  try {
    const actual = await realpath(path).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    })
    if (actual && actual !== path) throw new Error("位置已变化")
    if (actual) await rm(path, { recursive: true, force: true })
    db.run("DELETE FROM pending_removals WHERE kind=? AND id=?", [kind, id])
  } catch {
    logs.write("system", "warn", `记录已删除，但 ${kind} ${id.slice(0, 8)} 的产物尚未清理，重启后将重试。`)
    return false
  }
  return true
}

export async function retryRemovals(db: Database, dataDir: string, logs: SystemLog) {
  for (const item of db.query<Pending, []>("SELECT kind,id FROM pending_removals").all()) {
    await reclaim(db, dataDir, logs, item)
  }
}
