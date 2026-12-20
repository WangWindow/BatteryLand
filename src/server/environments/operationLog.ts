import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from "node:fs"
import { join } from "node:path"

const limit = 1024 * 1024

/**
 * 一次环境操作的输出：uv 的每一行和各步骤的说明，保存在计算目录里。
 * 只保留最近一次操作的日志，服务重启后不再保留。
 */
export class OperationLog {
  private handle: number | undefined
  private bytes = 0

  constructor(
    readonly directory: string,
    readonly id: string,
  ) {}

  private get file() {
    return join(this.directory, `${this.id}.log`)
  }

  open() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    for (const name of readdirSync(this.directory))
      if (name !== `${this.id}.log`) rmSync(join(this.directory, name), { force: true })
    this.handle = openSync(this.file, "a", 0o600)
  }

  write(line: string) {
    if (this.handle === undefined || this.bytes > limit) return
    const text = `${line.slice(0, 8192)}\n`
    try {
      writeSync(this.handle, text)
      this.bytes += text.length
    } catch {
      // 日志写不进去不影响操作本身
      this.close()
    }
  }

  close() {
    if (this.handle === undefined) return
    try {
      closeSync(this.handle)
    } catch {
      // 已经关闭
    }
    this.handle = undefined
  }
}
