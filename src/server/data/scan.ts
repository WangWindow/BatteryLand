import { lstat, readdir, realpath } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import type { IndexedFile } from "../../contracts/http/data"
import { UserError } from "../errors"
import { overlaps } from "../storage/paths"
import { readLabels } from "./labels"

const maxFiles = 100_000

export async function sourceRoot(path: string, dataDir: string) {
  if (!isAbsolute(path) || /[\r\n\0]/.test(path)) throw new UserError("请填写服务器上的绝对目录路径。")
  const root = await realpath(path).catch(() => {
    throw new UserError("无法访问数据源。请检查目录路径、挂载状态及读取权限。", 422)
  })
  if (overlaps(root, dataDir)) throw new UserError("数据源和持久目录必须互相独立，不能嵌套。")
  return root
}

/** Index exactly <root>/<group>/*.pkl. Never open a pickle or follow child symlinks. */
export async function scan(root: string, sourceId: string) {
  const entries = await readdir(root, { withFileTypes: true })
  const labels = new Set<string>()
  if (entries.some((entry) => entry.name === "Life labels" && entry.isDirectory())) {
    for (const item of await readdir(join(root, "Life labels"), { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith("_labels.json")) labels.add(item.name)
    }
  }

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
          // Stable for selection across scans. This is a metadata fingerprint, not a content digest.
          const key = [sourceId, group, name, info.size, info.mtimeNs].join("\0")
          const id = new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 32)
          return {
            id,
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
