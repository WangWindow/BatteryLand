import type { BigIntStats } from "node:fs"
import { lstat, readdir, realpath } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import type { IndexedFile } from "../../contracts/http/data"
import { UserError } from "../errors"
import { overlaps } from "../storage/paths"
import { labelFiles, readLabels } from "./labels"

const maxFiles = 100_000

/** Stable across identical scans. The content hash is computed separately on explicit open. */
export function fileId(sourceId: string, group: string, name: string, info: BigIntStats) {
  const key = [sourceId, group, name, info.size, info.mtimeNs].join("\0")
  return new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 32)
}

export async function sourceRoot(path: string, dataDir: string, workDir: string) {
  if (!isAbsolute(path) || /[\r\n\0]/.test(path)) throw new UserError("请填写服务器上的绝对目录路径。")
  const root = await realpath(path).catch(() => {
    throw new UserError("无法访问数据源。请检查目录路径、挂载状态及读取权限。", 422)
  })
  if (overlaps(root, dataDir) || overlaps(root, workDir))
    throw new UserError("数据源不能与持久目录、计算缓存目录互相嵌套。")
  return root
}

/** Index exactly <root>/<group>/*.pkl. Never open a pickle or follow child symlinks. */
export async function scan(root: string, sourceId: string) {
  const entries = await readdir(root, { withFileTypes: true })
  const labels = await labelFiles(root)

  const files: IndexedFile[] = []
  const nameCounts = new Map<string, number>()
  for (const entry of entries) {
    const group = entry.name
    if (!entry.isDirectory() || group.startsWith(".") || group === "Life labels") continue
    const dir = join(root, group)
    const children = await readdir(dir, { withFileTypes: true })
    const candidates = children.filter((file) => file.isFile() && /\.pkl$/i.test(file.name))
    if (candidates.length === 0) continue
    if (files.length + candidates.length > maxFiles) throw new UserError("单个目录最多支持 10 万个 PKL 文件。", 413)
    const lookup = await readLabels(root, group, labels)

    // Bound outstanding filesystem calls even for a source containing many thousands of files.
    for (let offset = 0; offset < candidates.length; offset += 32) {
      const batch = await Promise.all(
        candidates.slice(offset, offset + 32).map(async ({ name }) => {
          const info = await lstat(join(dir, name), { bigint: true })
          if (!info.isFile()) throw new UserError("扫描期间文件发生变化，请重新扫描。", 409)
          return {
            id: fileId(sourceId, group, name, info),
            group,
            name,
            bytes: Number(info.size),
            modifiedAt: Number(info.mtimeMs),
            ...lookup(name),
            copies: 1,
            selected: false,
          }
        }),
      )
      for (const file of batch) {
        nameCounts.set(file.name, (nameCounts.get(file.name) ?? 0) + 1)
        files.push(file)
      }
    }
  }
  if (!files.length) throw new UserError("未找到 PKL 文件。请选择包含 CALCE 等分组子目录的 BatteryLife 根目录。", 422)
  for (const file of files) file.copies = nameCounts.get(file.name) ?? 1
  return files
}
