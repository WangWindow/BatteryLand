import type { Database } from "bun:sqlite"
import { basename } from "node:path"
import type { Group, Source } from "../../contracts/http/data"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { overlaps } from "../storage/paths"
import { replaceFiles } from "./files"
import { scan, sourceRoot } from "./scan"

interface Root {
  id: string
  path: string
  name: string
}

/** The API returns source IDs and display names. Only this module resolves an ID to a server directory. */
export class Sources {
  private scanning = false

  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly logs: SystemLog,
  ) {}

  list(): Source[] {
    const sources = this.db
      .query<Omit<Source, "groups">, []>("SELECT id, name, scanned_at AS scannedAt, issue FROM sources ORDER BY rowid")
      .all()
    const groups = this.db.query<Group, [string]>(`
      SELECT group_name AS name, count(*) AS files, count(cycles) AS matched,
             count(label_key) - count(cycles) AS invalid, sum(copies > 1) AS duplicates,
             sum(selected) AS selected, sum(bytes) AS bytes
        FROM files WHERE source_id = ?
       GROUP BY group_name ORDER BY group_name COLLATE NOCASE`)
    return sources.map((source) => ({ ...source, groups: groups.all(source.id) }))
  }

  get(id: string): Root {
    const source = this.db.query<Root, [string]>("SELECT id, name, path FROM sources WHERE id = ?").get(id)
    if (!source) throw new UserError("数据源已移除，请刷新目录。", 404)
    return source
  }

  private requireIdle() {
    if (this.scanning) throw new UserError("正在扫描数据源，请稍后再试。", 409)
  }

  remove(id: string) {
    this.requireIdle()
    this.get(id)
    this.db.run("DELETE FROM sources WHERE id = ?", [id])
    this.logs.write("library", "info", `移除数据源 ${id.slice(0, 8)} 的索引，保留原目录。`)
  }

  /** Stage filesystem work outside SQLite. Only publish a complete index. */
  async index(path: string, currentId?: string) {
    this.requireIdle()
    this.scanning = true
    const id = currentId ?? crypto.randomUUID()
    const shortId = id.slice(0, 8)
    this.logs.write("library", "info", `开始${currentId ? "刷新" : "登记"}数据源 ${shortId}。`)
    try {
      const root = await sourceRoot(path, this.dataDir)
      if (currentId && root !== path) throw new UserError("源目录的真实位置已变化，请核对挂载。", 409)
      for (const item of this.db.query<Root, []>("SELECT id, name, path FROM sources").all()) {
        if (item.id !== id && overlaps(item.path, root)) {
          throw new UserError("此目录已登记或与现有数据源嵌套。请从已有数据源中选择。", 409)
        }
      }
      const files = await scan(root, id).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
          throw new UserError("目录或文件已不可用，请核对数据源的挂载和目录结构。", 422)
        }
        if (error.code === "EACCES" || error.code === "EPERM") {
          throw new UserError("读取被拒绝，请检查数据源及子目录的权限。", 403)
        }
        if (error.code === "EIO" || error.code === "ESTALE") {
          throw new UserError("读取数据源时发生错误，请检查数据盘或重新挂载目录。", 422)
        }
        throw error
      })
      const dropped = this.db.transaction(() => {
        this.db.run(
          `INSERT INTO sources (id, name, path, scanned_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET scanned_at = excluded.scanned_at, issue = NULL`,
          [id, basename(root), root, Date.now()],
        )
        return replaceFiles(this.db, id, files)
      })()
      this.logs.write("library", "info", `数据源 ${shortId} 已更新，共 ${files.length} 个文件。`)
      if (dropped) this.logs.write("library", "warn", `${dropped} 个已选文件发生变化或缺失，已移出选择。`)
      return { id, dropped }
    } catch (error) {
      if (error instanceof UserError) {
        if (currentId) this.db.run("UPDATE sources SET issue = ? WHERE id = ?", [error.message, currentId])
        this.logs.write("library", "warn", `数据源 ${shortId} 未更新。${error.message}`)
      }
      throw error
    } finally {
      this.scanning = false
    }
  }
}
