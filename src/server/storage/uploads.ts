import type { Database } from "bun:sqlite"
import { mkdir, realpath, rm } from "node:fs/promises"
import { join } from "node:path"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"

export function uploadPath(dataDir: string, id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new UserError("上传标识无效。")
  return join(dataDir, "uploads", id)
}

export async function ensureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if ((await realpath(path)) !== path) throw new UserError("上传目录路径异常，请检查持久目录。", 409)
}

/** Delete only an application-owned UUID after a rollback or an explicit remove operation. */
export async function discardUpload(dataDir: string, db: Database, logs: SystemLog, id: string) {
  if (!db.query("SELECT 1 FROM pending_uploads WHERE id=? AND id NOT IN (SELECT id FROM sources)").get(id)) return
  const target = uploadPath(dataDir, id)
  try {
    if ((await realpath(target)) !== target) throw new Error("Unexpected upload directory")
    await rm(target, { recursive: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      logs.write("library", "warn", `上传副本 ${id.slice(0, 8)} 尚未清理。请检查持久目录的权限，重启后重试。`)
      return
    }
  }
  db.run("DELETE FROM pending_uploads WHERE id=?", [id])
}

export async function reconcileUploads(dataDir: string, db: Database, logs: SystemLog) {
  const pending = db.query<{ id: string }, []>("SELECT id FROM pending_uploads").all()
  for (const item of pending) await discardUpload(dataDir, db, logs, item.id)
  // Rebase managed directories when a user moves the whole data directory.
  for (const item of db
    .query<{ id: string; path: string }, []>("SELECT id,path FROM sources WHERE origin='upload'")
    .all()) {
    const root = uploadPath(dataDir, item.id)
    if (root !== item.path) db.run("UPDATE sources SET path=? WHERE id=?", [root, item.id])
  }
}
