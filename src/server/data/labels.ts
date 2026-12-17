import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"
import type { IndexedFile } from "../../contracts/http/data"
import { UserError } from "../errors"

type Label = Pick<IndexedFile, "labelFile" | "labelKey" | "cycles" | "rawLabel">
const aliases: ReadonlyMap<string, string> = new Map([
  ["ISU_ILCC", "ISU-ILCC"],
  ["UL_PUR", "UL-PUR"],
])

const maxLabelBytes = 4 * 1024 * 1024

/** Read the documented sidecar for this group only. Never borrow a similarly named cell from another group. */
export async function readLabels(root: string, group: string, available: Set<string>) {
  const exact = `${group}_labels.json`
  const alias = aliases.get(group)
  const filename = !available.has(exact) && alias ? `${alias}_labels.json` : exact
  const values = new Map<string, unknown>()
  if (available.has(filename)) {
    const file = await open(join(root, "Life labels", filename), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > maxLabelBytes) {
        throw new UserError("寿命标签文件超过 4 MiB 或格式异常，请核对 Life labels 目录。", 422)
      }
      const data: unknown = JSON.parse((await file.readFile("utf8")).replace(/^\uFEFF/, ""))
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
