import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import Ajv from "ajv"
import { type CachedSummary, summarySchema } from "../../contracts/compute/signals"
import { ExpiredPreview, InvalidCacheError, UserError } from "../errors"
import { availableBytes } from "./paths"

const validSummary = new Ajv().compile<CachedSummary>(summarySchema)
const limit = 2 * 1024 ** 3
const stagingPrefix = ".building-"

interface Entry {
  bytes: number
  used: number
  readers: number
  invalid: boolean
}

function validate(data: unknown) {
  if (!validSummary(data) || data.cycles.some((c) => (c.points === 0) !== (c.part === null))) {
    throw new UserError("读取器返回的循环摘要不完整，请检查文件格式和读取环境版本。", 422)
  }
  return data
}

/** Only account for directories with an application-owned layout. */
async function inspect(path: string) {
  if (!(await lstat(path)).isDirectory()) return null
  const names = await readdir(path)
  if (names.some((name) => !/^(\d+\.parquet|summary\.json)$/.test(name))) return null
  let bytes = 0
  let empty = false
  for (const name of names) {
    const stat = await lstat(join(path, name))
    if (!stat.isFile()) return null
    if (!stat.size) empty = true
    bytes += stat.size
  }
  return { names, bytes, empty }
}

async function snapshotBytes(path: string, summary: CachedSummary) {
  const info = await inspect(path)
  if (!info) throw new UserError("信号缓存目录含有其他文件，请检查计算目录。", 403)
  const parts = new Set<string>()
  for (const cycle of summary.cycles) if (cycle.part !== null) parts.add(`${cycle.part}.parquet`)
  if (
    info.empty ||
    !parts.size ||
    info.names.length !== parts.size + 1 ||
    !info.names.includes("summary.json") ||
    info.names.some((name) => name !== "summary.json" && !parts.has(name))
  ) {
    throw new InvalidCacheError()
  }
  return info.bytes
}

/** One writer publishes immutable cell directories. Readers pin only the active requests. */
export class SignalCache {
  readonly root: string
  private readonly entries = new Map<string, Entry>()
  private opening?: Promise<void>

  constructor(workDir: string) {
    this.root = join(workDir, "cache", "batterylife-v1")
  }

  private async open() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await realpath(this.root)) !== this.root) throw new UserError("缓存目录包含符号链接，请核对计算目录。", 403)
    for (const dir of await readdir(this.root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const staging = /^\.building-[a-zA-Z0-9]{6}$/.test(dir.name)
      if (!staging && !/^[a-f0-9]{64}$/.test(dir.name)) continue
      const path = join(this.root, dir.name)
      const info = await inspect(path)
      if (!info) continue
      if (staging) {
        await rm(path, { recursive: true })
      } else {
        this.entries.set(dir.name, {
          bytes: info.bytes,
          used: (await lstat(path)).mtimeMs,
          readers: 0,
          invalid: info.empty || !info.names.includes("summary.json"),
        })
      }
    }
  }

  private async ready() {
    this.opening ??= this.open().catch((error) => {
      this.opening = undefined
      throw error
    })
    await this.opening
  }

  async status() {
    await this.ready()
    let cacheBytes = 0
    for (const entry of this.entries.values()) cacheBytes += entry.bytes
    return { cacheBytes, cacheLimit: limit, cacheEntries: this.entries.size }
  }

  async clear() {
    await this.ready()
    if ((await realpath(this.root)) !== this.root) throw new UserError("请核对缓存目录的位置。", 403)
    const removed = { removed: 0, bytes: 0, skipped: 0 }
    for (const [digest, entry] of this.entries) {
      if (entry.readers) {
        removed.skipped++
        continue
      }
      await this.evict(digest, entry)
      removed.removed++
      removed.bytes += entry.bytes
    }
    return removed
  }

  private async evict(digest: string, entry: Entry) {
    if (entry.readers) throw new UserError("缓存仍在使用，请稍后重新打开电芯。", 409)
    entry.invalid = true
    const path = join(this.root, digest)
    const owned = await inspect(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return true
    })
    if (!owned) throw new UserError("信号目录含有非缓存文件，已停止清理。", 403)
    await rm(path, { recursive: true, force: true })
    this.entries.delete(digest)
  }

  private async reclaim(bytes: number) {
    if (bytes <= 0) return
    const oldest = [...this.entries].filter(([, entry]) => !entry.readers).sort((a, b) => a[1].used - b[1].used)
    if (oldest.reduce((total, [, entry]) => total + entry.bytes, 0) < bytes)
      throw new UserError("计算目录可用空间不足或缓存正被占用，请清理计算盘后重试。", 507)
    for (const [digest, entry] of oldest) {
      await this.evict(digest, entry)
      bytes -= entry.bytes
      if (bytes <= 0) return
    }
  }

  private touch(digest: string, entry: Entry) {
    const now = Date.now()
    if (now - entry.used > 60_000) {
      const at = new Date(now)
      void utimes(join(this.root, digest), at, at).catch(() => {})
    }
    entry.used = now
  }

  async getOrCreate(digest: string, sourceBytes: number, create: (directory: string) => Promise<unknown>) {
    await this.ready()
    const path = join(this.root, digest)
    const previous = this.entries.get(digest)
    if (previous) {
      if (!previous.invalid) {
        try {
          const file = join(path, "summary.json")
          if (!(await lstat(file)).isFile()) throw new UserError("缓存摘要不是常规文件。", 403)
          const summary = validate(await Bun.file(file).json())
          previous.bytes = await snapshotBytes(path, summary)
          this.touch(digest, previous)
          return { summary, cached: true }
        } catch (error) {
          // Transient permission and I/O errors do not establish corruption.
          if (
            !(
              error instanceof SyntaxError ||
              error instanceof InvalidCacheError ||
              (error instanceof UserError && error.status === 422) ||
              (error as NodeJS.ErrnoException).code === "ENOENT"
            )
          )
            throw error
          previous.invalid = true
        }
      }
      await this.evict(digest, previous)
    }
    // Estimate the scratch space before decoding. The compressed size is only known afterwards.
    const shortage = sourceBytes - (await availableBytes(this.root))
    if (shortage > 0) {
      await this.reclaim(shortage)
      if ((await availableBytes(this.root)) < sourceBytes)
        throw new UserError("计算盘剩余空间不足以解码这块电芯。", 507)
    }
    const stage = await mkdtemp(join(this.root, stagingPrefix))
    try {
      const summary = validate(await create(stage))
      await writeFile(join(stage, "summary.json"), JSON.stringify(summary), { mode: 0o600 })
      const bytes = await snapshotBytes(stage, summary)
      if (bytes > limit) throw new UserError("单个电芯的信号超出缓存容量。", 413)
      await this.reclaim((await this.status()).cacheBytes + bytes - limit)
      await rename(stage, path)
      this.entries.set(digest, { bytes, used: Date.now(), readers: 0, invalid: false })
      return { summary, cached: false }
    } catch (error) {
      await rm(stage, { recursive: true, force: true })
      throw error
    }
  }

  async read<T>(digest: string, load: () => Promise<T>) {
    const entry = this.entries.get(digest)
    if (!entry || entry.invalid) throw new ExpiredPreview()
    this.touch(digest, entry)
    entry.readers++
    try {
      return await load()
    } catch (error) {
      if (error instanceof InvalidCacheError) entry.invalid = true
      throw error
    } finally {
      entry.readers--
    }
  }
}
