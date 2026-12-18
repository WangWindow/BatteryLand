import type { Database } from "bun:sqlite"
import { mkdir, readdir, realpath, rm } from "node:fs/promises"
import { join } from "node:path"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"

const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Per-task staging. Only the scheduler holding the instance lock may reclaim an abandoned directory. */
export class JobFiles {
  private readonly root: string

  constructor(
    workDir: string,
    private readonly logs: SystemLog,
  ) {
    this.root = join(workDir, "jobs")
  }

  async open(db: Database) {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await realpath(this.root)) !== this.root) throw new Error("计算临时目录不能使用符号链接。")
    const known = db.query("SELECT id FROM scheduled_tasks WHERE id=? LIMIT 1")
    for (const item of await readdir(this.root, { withFileTypes: true })) {
      if (item.isDirectory() && jobId.test(item.name) && known.get(item.name)) await this.discard(item.name)
    }
  }

  async create(id: string) {
    if (!jobId.test(id)) throw new UserError("计算任务编号无效。")
    const dir = join(this.root, id)
    await mkdir(dir, { mode: 0o700 })
    if ((await realpath(dir)) !== dir) throw new UserError("计算临时目录位置已变化。", 409)
    await mkdir(join(dir, "tmp"), { mode: 0o700 })
    return dir
  }

  async discard(id: string) {
    if (!jobId.test(id)) return
    const dir = join(this.root, id)
    try {
      if ((await realpath(dir)) === dir) await rm(dir, { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `任务 ${id.slice(0, 8)} 的临时目录未清理，重启后将重试。`)
    }
  }
}
