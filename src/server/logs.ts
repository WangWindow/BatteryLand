import { appendFileSync, existsSync, lstatSync, readFileSync, renameSync } from "node:fs"
import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { type LogEntry, type Operation, operationNames } from "../contracts/http/system"

const segmentBytes = 1024 * 1024
const viewLimit = 200
const rotatedFiles = 3

function parseLine(line: string): LogEntry | undefined {
  try {
    const { id, at, scope, level, message, operation } = JSON.parse(line) as LogEntry
    if (
      typeof id === "string" &&
      Number.isFinite(at) &&
      ["system", "library", "compute", "operation"].includes(scope) &&
      ["info", "warn", "error"].includes(level) &&
      typeof message === "string"
    )
      return {
        id,
        at,
        scope,
        level,
        message,
        operation:
          operation && Object.hasOwn(operationNames, operation.action) && typeof operation.target === "string"
            ? { action: operation.action, target: operation.target }
            : undefined,
      }
  } catch {
    // A partially written last line must not prevent startup.
  }
}

/** Local operator events only. Never pass arbitrary request bodies, file paths or raw exceptions here. */
export class SystemLog {
  private readonly file: string
  private readonly entries: LogEntry[] = []
  private bytes = 0
  private writeFailures = 0

  constructor(dataDir: string) {
    this.file = join(dataDir, "logs", "system.jsonl")
    const info = lstatSync(this.file, { throwIfNoEntry: false })
    if (info) {
      if (!info.isFile() || info.nlink !== 1) throw new Error("日志必须是持久目录中的独立文件。")
      this.bytes = info.size
      if (this.bytes <= segmentBytes) {
        const text = readFileSync(this.file, "utf8")
        // Keep a torn last entry separate from the next valid record on restart.
        if (text && !text.endsWith("\n") && this.bytes < segmentBytes) {
          appendFileSync(this.file, "\n")
          this.bytes++
        }
        const lines = text.trimEnd().split("\n")
        for (const line of lines.slice(-viewLimit)) {
          const item = parseLine(line)
          if (item) this.entries.push(item)
        }
      }
    }
  }

  recent() {
    return this.entries
  }

  /** Only the explicit history view reads the rotated files. Keep live polling in memory. */
  async history() {
    const records = new Map<string, LogEntry>()
    let skipped = 0
    for (let i = rotatedFiles; i >= 0; i--) {
      const path = i ? `${this.file}.${i}` : this.file
      try {
        const info = await lstat(path)
        if (!info.isFile() || info.nlink !== 1 || info.size > segmentBytes) {
          skipped++
          continue
        }
        const text = await readFile(path, "utf8")
        for (const line of text.split("\n")) {
          if (!line) continue
          const entry = parseLine(line)
          if (entry) records.set(entry.id, entry)
          else skipped++
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") skipped++
      }
    }
    for (const row of this.entries) records.set(row.id, row)
    return { entries: [...records.values()].sort((a, b) => b.at - a.at), skipped, writeFailures: this.writeFailures }
  }

  write(scope: LogEntry["scope"], level: LogEntry["level"], message: string, operation?: Operation) {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      at: Date.now(),
      scope,
      level,
      message,
      operation: operation && {
        action: operation.action,
        target: operation.target
          .replace(/[\p{Cc}]/gu, " ")
          .trim()
          .slice(0, 160),
      },
    }
    this.entries.push(entry)
    if (this.entries.length > viewLimit) this.entries.shift()
    const line = `${JSON.stringify(entry)}\n`
    try {
      if (this.bytes + Buffer.byteLength(line) > segmentBytes) {
        for (let i = rotatedFiles; i >= 1; i--) {
          const from = i === 1 ? this.file : `${this.file}.${i - 1}`
          if (existsSync(from)) renameSync(from, `${this.file}.${i}`)
        }
        this.bytes = 0
      }
      appendFileSync(this.file, line, { mode: 0o600 })
      this.bytes += Buffer.byteLength(line)
    } catch {
      entry.memoryOnly = true
      this.writeFailures++
      console.error("系统日志写入失败，请检查持久目录的权限和剩余空间。")
    }
  }
}
