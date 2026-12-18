import type { Database } from "bun:sqlite"
import { realpath } from "node:fs/promises"
import { basename } from "node:path"
import type { Group, Source } from "../../contracts/http/data"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { overlaps } from "../storage/paths"
import { discardUpload, uploadPath } from "../storage/uploads"
import { pruneProfiles } from "./catalog"
import { replaceFiles } from "./files"
import { scan, sourceRoot } from "./scan"

interface Root {
  id: string
  path: string
  origin: Source["origin"]
  name: string
}

/** Resolve registered server paths internally. The API exposes IDs and display names. */
export class Sources {
  private scanning = false

  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly workDir: string,
    private readonly logs: SystemLog,
  ) {}

  list(): Source[] {
    const sources = this.db
      .query<Omit<Source, "groups">, []>(
        "SELECT id, name, origin, scanned_at AS scannedAt, issue FROM sources ORDER BY rowid",
      )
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
    const source = this.db.query<Root, [string]>("SELECT id, name, path, origin FROM sources WHERE id = ?").get(id)
    if (!source) throw new UserError("数据源已移除，请刷新目录。", 404)
    return source
  }

  private requireIdle() {
    if (this.scanning) throw new UserError("正在扫描数据源，请稍后再试。", 409)
  }

  async remove(id: string, deleteCopies: boolean) {
    this.requireIdle()
    const source = this.get(id)
    const busy = this.db
      .query<{ number: number }, [string]>(`SELECT r.number FROM runs r
      JOIN split_versions s ON s.id=r.split_id JOIN dataset_versions v ON v.id=s.version_id
      WHERE r.finished_at IS NULL AND EXISTS (
        SELECT 1 FROM dataset_members m WHERE m.source_id=?1 AND (
          m.version_id=v.id OR m.version_id IN (SELECT json_extract(value,'$.versionId') FROM json_each(r.clients))
        )) ORDER BY r.number LIMIT 1`)
      .get(id)
    const diagnosing = this.db
      .query(`SELECT 1 FROM domain_analyses an JOIN runs r ON r.id=an.source_id
       JOIN split_versions s ON s.id IN(r.split_id,an.split_id)
       JOIN dataset_versions v ON v.id=s.version_id
       WHERE an.state IN('queued','preparing') AND EXISTS(SELECT 1 FROM dataset_members m WHERE m.version_id=v.id AND m.source_id=?) LIMIT 1`)
      .get(id)
    if (diagnosing) throw new UserError("域诊断正在使用此数据源，请先结束或取消。", 409)
    if (busy) throw new UserError(`运行 R${busy.number} 正在使用此数据源。结束或取消后才能移除。`, 409)
    const uploaded = source.origin === "upload"
    if (uploaded !== deleteCopies) throw new UserError("数据源类型已变化，请确认要移除的内容。", 409)
    this.db.transaction(() => {
      this.db.run("DELETE FROM sources WHERE id=?", [id])
      if (uploaded) this.db.run("INSERT INTO pending_uploads(id) VALUES(?)", [id])
      pruneProfiles(this.db)
    })()
    if (uploaded) await discardUpload(this.dataDir, this.db, this.logs, id)
    this.logs.write(
      "library",
      "info",
      `移除数据源 ${id.slice(0, 8)} 的索引${uploaded ? "和上传记录" : "，保留原目录"}。`,
      { action: "delete", target: source.name },
    )
  }

  requireNewName(name: string) {
    if (this.db.query("SELECT 1 FROM sources WHERE name=? COLLATE NOCASE").get(name))
      throw new UserError("已有同名数据源，请修改上传名称。", 409)
  }

  index(path: string) {
    return this.publish({ id: crypto.randomUUID(), path, name: basename(path), origin: "directory" }, false)
  }
  refresh(id: string) {
    return this.publish(this.get(id), true)
  }
  upload(id: string, name: string) {
    this.requireNewName(name)
    return this.publish({ id, path: uploadPath(this.dataDir, id), name, origin: "upload" }, false)
  }

  /** Stage filesystem work outside SQLite. Only publish a complete index. */
  private async publish(source: Root, refresh: boolean) {
    this.requireIdle()
    this.scanning = true
    const { id, path, origin } = source
    const shortId = id.slice(0, 8)
    this.logs.write("library", "info", `开始${refresh ? "刷新" : "登记"}数据源 ${shortId}。`)
    try {
      const root =
        origin === "directory"
          ? await sourceRoot(path, this.dataDir, this.workDir)
          : await realpath(uploadPath(this.dataDir, id)).catch(() => {
              throw new UserError("找不到上传副本，请检查持久目录。", 409)
            })
      if ((refresh || origin === "upload") && root !== path)
        throw new UserError("源目录的真实位置已变化，请核对挂载。", 409)
      for (const item of this.db.query<Root, []>("SELECT id, name, path, origin FROM sources").all()) {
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
          `INSERT INTO sources (id, name, path, origin, scanned_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET scanned_at = excluded.scanned_at, issue = NULL`,
          [id, origin === "upload" ? source.name : basename(root), root, origin, Date.now()],
        )
        if (origin === "upload") this.db.run("DELETE FROM pending_uploads WHERE id=?", [id])
        return replaceFiles(this.db, id, files)
      })()
      this.logs.write("library", "info", `数据源 ${shortId} 已更新，共 ${files.length} 个文件。`, {
        action: refresh ? "update" : origin === "upload" ? "import" : "create",
        target: origin === "upload" ? source.name : basename(root),
      })
      if (dropped) this.logs.write("library", "warn", `${dropped} 个已选文件发生变化或缺失，已移出选择。`)
      return { id, dropped }
    } catch (error) {
      if (error instanceof UserError) {
        if (refresh) this.db.run("UPDATE sources SET issue = ? WHERE id = ?", [error.message, id])
        this.logs.write("library", "warn", `数据源 ${shortId} 未更新。${error.message}`)
      }
      throw error
    } finally {
      this.scanning = false
    }
  }
}
