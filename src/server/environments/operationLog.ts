import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from "node:fs"
import { join } from "node:path"

const limit = 1024 * 1024
const lineLimit = 8192
// Reserve space for the last output and final status, including multibyte characters.
const reserve = 96 * 1024

export function clearOperationLogs(directory: string) {
  try {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.isFile() && /^[a-f0-9]{32}\.log$/.test(item.name)) rmSync(join(directory, item.name), { force: true })
    }
  } catch {
    // A missing or locked previous log should not block a new operation.
  }
}

/** Only the latest operation is available in the environment console. */
export class OperationLog {
  private handle: number | undefined
  private bytes = 0
  private tail = ""

  constructor(
    readonly directory: string,
    readonly id: string,
  ) {}

  open() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    clearOperationLogs(this.directory)
    this.handle = openSync(join(this.directory, `${this.id}.log`), "wx", 0o600)
  }

  write(line: string) {
    if (this.handle === undefined) return
    const text = `${line.slice(0, lineLimit)}\n`
    if (this.tail || this.bytes + Buffer.byteLength(text) > limit - reserve) {
      this.tail = (this.tail + text).slice(-2 * lineLimit)
    } else this.append(text)
  }

  finish(status: string) {
    if (this.tail) this.append(`… 已省略中间输出 …\n${this.tail}`)
    this.append(`${status.slice(0, lineLimit)}\n`)
    this.close()
  }

  private append(text: string) {
    if (this.handle === undefined) return
    try {
      this.bytes += writeSync(this.handle, text)
    } catch {
      this.close()
    }
  }

  close() {
    if (this.handle === undefined) return
    try {
      closeSync(this.handle)
    } catch {
      // The operation can finish even when logging fails.
    }
    this.handle = undefined
  }
}
