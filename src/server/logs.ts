import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"
import type { LogEntry } from "../contracts/http/system"

const segmentBytes = 1024 * 1024
const viewLimit = 200

/** Local operator events only. Never pass arbitrary request bodies, file paths or raw exceptions here. */
export class SystemLog {
  private readonly file: string
  private readonly entries: LogEntry[] = []
  private bytes = 0

  constructor(dataDir: string) {
    this.file = join(dataDir, "logs", "system.jsonl")
    if (existsSync(this.file)) {
      this.bytes = statSync(this.file).size
      if (this.bytes <= segmentBytes) {
        const lines = readFileSync(this.file, "utf8").trimEnd().split("\n")
        for (const line of lines.slice(-viewLimit)) {
          try {
            const item: LogEntry = JSON.parse(line)
            if (item && typeof item.message === "string" && Number.isFinite(item.at)) this.entries.push(item)
          } catch {
            // An interrupted final write must not prevent startup.
          }
        }
      }
    }
  }

  recent() {
    return this.entries
  }

  write(scope: LogEntry["scope"], level: LogEntry["level"], message: string) {
    const entry = { id: crypto.randomUUID(), at: Date.now(), scope, level, message }
    this.entries.push(entry)
    if (this.entries.length > viewLimit) this.entries.shift()
    const line = `${JSON.stringify(entry)}\n`
    try {
      if (this.bytes + Buffer.byteLength(line) > segmentBytes) {
        for (let i = 3; i >= 1; i--) {
          const from = i === 1 ? this.file : `${this.file}.${i - 1}`
          if (existsSync(from)) renameSync(from, `${this.file}.${i}`)
        }
        this.bytes = 0
      }
      appendFileSync(this.file, line, { mode: 0o600 })
      this.bytes += Buffer.byteLength(line)
    } catch {
      console.error("系统日志写入失败，请检查持久目录的权限和剩余空间。")
    }
  }
}
