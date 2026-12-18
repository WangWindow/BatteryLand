import type { Database } from "bun:sqlite"
import { constants } from "node:fs"
import { mkdir, open, realpath, rmdir } from "node:fs/promises"
import { join } from "node:path"
import {
  checkUpload,
  type UploadItem,
  type UploadPlan,
  type UploadStatus,
  uploadChunkBytes,
} from "../../contracts/http/uploads"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { availableBytes, fileGuards, matchesFile } from "../storage/paths"
import { discardUpload, ensureDirectory, uploadPath } from "../storage/uploads"
import { readableError } from "./cells"
import type { Sources } from "./sources"

interface Transfer {
  id: string
  plan: UploadPlan
  bytes: number
  received: number
  index: number
  offset: number
  writing?: Promise<void>
  committing?: boolean
  cancelled?: boolean
}

async function append(root: string, item: UploadItem, offset: number, bytes: ArrayBuffer) {
  const group = join(root, item.group)
  if (!offset) await ensureDirectory(group)
  if ((await realpath(group)) !== group) throw new UserError("上传分组目录发生变化。", 409)
  const path = join(group, item.name)
  const flags = fileGuards | constants.O_WRONLY | (offset ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL)
  const fd = await open(path, flags, 0o600)
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size !== offset || !(await matchesFile(fd, path)))
      throw new UserError("上传副本或传输位置已变化。", 409)
    await fd.writeFile(Buffer.from(bytes))
  } finally {
    await fd.close()
  }
}

/** One transfer, one ordered stream. Only the server ever turns the declared names into paths. */
export class Uploads {
  private transfer?: Transfer
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly logs: SystemLog,
    private readonly sources: Sources,
  ) {}

  async status(): Promise<UploadStatus> {
    const available = await availableBytes(this.dataDir)
    const t = this.transfer
    return {
      available,
      windows: process.platform === "win32",
      pending: t ? { id: t.id, name: t.plan.name, received: t.received, bytes: t.bytes } : null,
    }
  }

  private expire(t: Transfer) {
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => void this.cancel(t.id).catch(() => this.logs.write("library", "warn", "过期上传清理失败。")),
      15 * 60 * 1000,
    )
    this.timer.unref()
  }

  async start(plan: UploadPlan) {
    const error = checkUpload(plan, process.platform === "win32")
    if (error) throw new UserError(error)
    this.sources.requireNewName(plan.name)
    if (this.transfer) throw new UserError("已有未完成的上传，请完成或取消该上传。", 409)
    const bytes = plan.files.reduce((sum, file) => sum + file.bytes, 0)
    const id = crypto.randomUUID()
    const t: Transfer = { id, bytes, plan, received: 0, index: 0, offset: 0, committing: true }
    this.transfer = t
    try {
      if ((await availableBytes(this.dataDir)) < bytes)
        throw new UserError("持久目录可用空间不足。若数据已在服务器上，可直接登记原始目录。", 507)
      await ensureDirectory(join(this.dataDir, "uploads"))
      const root = uploadPath(this.dataDir, id)
      await mkdir(root, { mode: 0o700 })
      try {
        this.db.run("INSERT INTO pending_uploads(id) VALUES(?)", [id])
      } catch (error) {
        await rmdir(root)
        throw error
      }
      t.committing = false
      this.expire(t)
      this.logs.write("library", "info", `上传 ${id.slice(0, 8)} 开始，共 ${plan.files.length} 个文件。`)
      return { id }
    } catch (error) {
      this.transfer = undefined
      throw readableError(error)
    }
  }

  private current(id: string) {
    const t = this.transfer
    if (!t || t.id !== id || t.cancelled) throw new UserError("上传已取消或过期。请重新选择文件。", 409)
    if (t.committing) throw new UserError("正在登记上传，请稍候。", 409)
    return t
  }

  async put(id: string, index: number, offset: number, chunk: ArrayBuffer) {
    const t = this.current(id)
    const item = t.plan.files[index]
    if (t.writing || index !== t.index || offset !== t.offset || !item)
      throw new UserError("上传文件或偏移量与当前进度不匹配。", 409)
    if (chunk.byteLength !== Math.min(uploadChunkBytes, item.bytes - offset))
      throw new UserError("文件分块长度不匹配。", 409)
    clearTimeout(this.timer)
    try {
      t.writing = append(uploadPath(this.dataDir, id), item, offset, chunk)
      await t.writing
      t.offset += chunk.byteLength
      t.received += chunk.byteLength
      if (t.offset === item.bytes) {
        t.index++
        t.offset = 0
      }
    } catch (error) {
      throw readableError(error)
    } finally {
      t.writing = undefined
      if (!t.cancelled) this.expire(t)
    }
  }

  async finish(id: string) {
    const t = this.current(id)
    if (t.writing || t.index !== t.plan.files.length || t.received !== t.bytes)
      throw new UserError("尚有文件未传输完成。", 409)
    t.committing = true
    clearTimeout(this.timer)
    try {
      return await this.sources.upload(id, t.plan.name)
    } catch (error) {
      await discardUpload(this.dataDir, this.db, this.logs, id)
      throw error
    } finally {
      this.transfer = undefined
    }
  }

  async cancel(id: string) {
    if (!this.transfer || this.transfer.id !== id || this.transfer.cancelled) return
    const t = this.current(id)
    t.cancelled = true
    clearTimeout(this.timer)
    try {
      await t.writing?.catch(() => {})
      await discardUpload(this.dataDir, this.db, this.logs, id)
      this.logs.write("library", "info", `取消未完成的上传 ${id.slice(0, 8)}。`)
    } finally {
      this.transfer = undefined
    }
  }

  async close() {
    if (this.transfer) await this.cancel(this.transfer.id)
  }
}
