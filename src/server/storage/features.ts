import { lstat, mkdir, readdir, readFile, realpath, rename, unlink, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { UserError } from "../errors"
import { availableBytes } from "./paths"

const maxBytes = 512 * 1024 ** 2
const maxEntries = 4096

function checksum(key: string, bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(key).update(bytes).digest()
}

/** Content-addressed numerical outputs, with separate limits for training tensors and study tables. */
export class FeatureCache {
  private readonly root: string
  private readonly extension: string
  private readonly entries = new Map<string, number>()
  private opening?: Promise<void>
  private size = 0

  constructor(workDir: string, kind: "features" | "studies" = "features") {
    this.root = join(workDir, "cache", kind)
    this.extension = kind === "studies" ? "parquet" : "f32"
  }

  private prepare() {
    this.opening ??= this.open().catch((error) => {
      this.opening = undefined
      throw error
    })
    return this.opening
  }

  async status() {
    await this.prepare()
    return {
      cacheBytes: this.size,
      cacheLimit: maxBytes,
      cacheEntries: this.entries.size,
      cacheEntryLimit: maxEntries,
    }
  }

  private async open() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await realpath(this.root)) !== this.root) throw new UserError("请检查特征缓存目录的位置。", 403)
    const files = []
    for (const name of await readdir(this.root)) {
      if (!/^[a-f0-9]{64}\.(?:f32|parquet)$/.test(name) || !name.endsWith(`.${this.extension}`)) continue
      const path = join(this.root, name)
      const stat = await lstat(path)
      if (stat.isFile()) files.push({ path, used: stat.mtimeMs, bytes: stat.size })
    }
    for (const { path, bytes } of files.sort((a, b) => a.used - b.used)) {
      this.entries.set(path, bytes)
      this.size += bytes
    }
  }

  has(key: string) {
    return this.entries.has(join(this.root, `${key}.${this.extension}`))
  }

  async get(key: string, length?: number) {
    await this.prepare()
    const path = join(this.root, `${key}.${this.extension}`)
    const size = this.entries.get(path)
    if (size === undefined) return
    try {
      const stat = await lstat(path)
      if (
        !stat.isFile() ||
        stat.size !== size ||
        stat.size > maxBytes ||
        (length !== undefined && stat.size !== length + 32)
      )
        return
      const buffer = await readFile(path)
      const values = buffer.subarray(32)
      if ((length !== undefined && values.length !== length) || !buffer.subarray(0, 32).equals(checksum(key, values)))
        return
      this.entries.delete(path)
      this.entries.set(path, size)
      const now = new Date()
      await utimes(path, now, now)
      return values
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }

  private async evict(path: string) {
    await unlink(path).catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    this.size -= this.entries.get(path) ?? 0
    this.entries.delete(path)
  }

  async clear() {
    await this.prepare()
    if ((await realpath(this.root)) !== this.root) throw new UserError("请核对特征缓存目录的位置。", 403)
    const result = { removed: this.entries.size, bytes: this.size, skipped: 0 }
    for (const path of this.entries.keys()) await this.evict(path)
    return result
  }

  async put(key: string, values: Uint8Array, remainingInputBytes: number) {
    await this.prepare()
    const path = join(this.root, `${key}.${this.extension}`)
    const bytes = 32 + values.length
    // A cache miss must not consume space needed for the rest of the input file.
    if (bytes > maxBytes || (await availableBytes(this.root)) < bytes + remainingInputBytes) return
    const previous = this.entries.get(path)
    if (previous !== undefined) {
      this.entries.delete(path)
      this.size -= previous
    }
    while (this.size + bytes > maxBytes || this.entries.size >= maxEntries) {
      const oldest = this.entries.keys().next().value
      if (!oldest) break
      await this.evict(oldest)
    }
    const temp = `${path}.${crypto.randomUUID()}`
    try {
      await writeFile(temp, Buffer.concat([checksum(key, values), values]), { flag: "wx", mode: 0o600 })
      await rename(temp, path)
    } finally {
      await unlink(temp).catch(() => {})
    }
    this.entries.set(path, bytes)
    this.size += bytes
  }
}
