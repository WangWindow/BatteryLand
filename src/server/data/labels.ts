import type { Database } from "bun:sqlite"
import { constants } from "node:fs"
import { open, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import type { IndexedFile } from "../../contracts/http/data"
import { maxLabelBytes } from "../../contracts/http/uploads"
import { UserError } from "../errors"
import { fileGuards, matchesFile } from "../storage/paths"

type Label = Pick<IndexedFile, "labelFile" | "labelKey" | "cycles" | "rawLabel">
const aliases: ReadonlyMap<string, string> = new Map([
  ["ISU_ILCC", "ISU-ILCC"],
  ["UL_PUR", "UL-PUR"],
])

export async function labelFiles(root: string) {
  const directory = join(root, "Life labels")
  const names = new Set<string>()
  try {
    if ((await realpath(directory)) !== directory) throw new UserError("寿命标签目录不能使用符号链接。", 422)
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith("_labels.json")) names.add(item.name)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  return names
}

/** Read the documented sidecar for this group only. Never borrow a similarly named cell from another group. */
export async function readLabels(root: string, group: string, available: Set<string>) {
  const exact = `${group}_labels.json`
  const alias = aliases.get(group)
  const filename = !available.has(exact) && alias ? `${alias}_labels.json` : exact
  const values = new Map<string, unknown>()
  if (available.has(filename)) {
    const path = join(root, "Life labels", filename)
    const file = await open(path, constants.O_RDONLY | fileGuards)
    try {
      if (!(await matchesFile(file, path))) throw new UserError("寿命标签文件位置已变化，请刷新索引。", 409)
      const info = await file.stat({ bigint: true })
      if (!info.isFile() || info.size > maxLabelBytes) {
        throw new UserError("寿命标签文件超过 4 MiB 或格式异常，请核对 Life labels 目录。", 422)
      }
      const data: unknown = JSON.parse((await file.readFile("utf8")).replace(/^\uFEFF/, ""))
      if ((await file.stat({ bigint: true })).ctimeNs !== info.ctimeNs)
        throw new UserError("寿命标签文件在读取时发生变化，请刷新索引。", 409)
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new SyntaxError()
      for (const [key, value] of Object.entries(data)) values.set(key, value)
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new UserError("寿命标签 JSON 应为文件名到循环次数的映射，请核对 Life labels 目录。", 422)
      }
      throw error
    } finally {
      await file.close()
    }
  }

  return (name: string): Label => {
    // Tongji's distributed labels use "-#" where some PKL names contain "--".
    const key = group === "Tongji" && !values.has(name) ? name.replaceAll("--", "-#") : name
    const value = values.get(key)
    const rawLabel = typeof value === "number" && Number.isFinite(value) ? value : null
    return {
      labelFile: available.has(filename) ? filename : null,
      labelKey: values.has(key) ? key : null,
      rawLabel,
      cycles: rawLabel !== null && Number.isSafeInteger(rawLabel) && rawLabel > 0 ? rawLabel : null,
    }
  }
}

export type FrozenLabels = Omit<Label, "cycles">
export interface LabelInput extends FrozenLabels {
  sourceId: string
  group: string
  name: string
  eol: number | null
}

/** A changed JSON label is independent of the PKL's content hash and modification time. */
export async function verifyLabels(db: Database, cells: LabelInput[], signal: AbortSignal) {
  const sources = new Map<string, Map<string, LabelInput[]>>()
  for (const cell of cells) {
    let groups = sources.get(cell.sourceId)
    if (!groups) {
      groups = new Map()
      sources.set(cell.sourceId, groups)
    }
    const group = groups.get(cell.group) ?? []
    group.push(cell)
    groups.set(cell.group, group)
  }
  for (const [id, groups] of sources) {
    signal.throwIfAborted()
    const source = db.query<{ path: string }, [string]>("SELECT path FROM sources WHERE id=?").get(id)
    if (!source) throw new UserError("原始数据源不可用，请核对目录。", 409)
    try {
      const available = await labelFiles(source.path)
      for (const [group, items] of groups) {
        signal.throwIfAborted()
        const lookup = await readLabels(source.path, group, available)
        for (const cell of items) {
          const label = lookup(cell.name)
          if (
            cell.labelFile !== label.labelFile ||
            cell.labelKey !== label.labelKey ||
            cell.rawLabel !== label.rawLabel ||
            cell.eol !== label.cycles
          )
            throw new UserError(
              `${group}/${cell.name} 的寿命标签或来源与数据集版本不一致。请核对原始标签并刷新索引。`,
              409,
            )
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof UserError) throw error
      throw new UserError("无法核对寿命标签，请检查原始目录的挂载和读取权限。", 409)
    }
  }
}
