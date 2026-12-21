import {
  type DatasetDetail,
  type DatasetMember,
  defaultParameters,
  type Role,
  type SplitParameters,
  type SplitPreview,
  type SplitVersion,
} from "../../../contracts/http/datasets"
import { ambiguousSource, type ImportIssue, type ImportRequest, matchSource } from "../../../contracts/http/splitImport"
import { download } from "../../ui/download"
import { downloadPrefix } from "../../ui/format"
import { available } from "./labels"

type Document = Record<string, unknown>
type ManifestEntry = ImportRequest["entries"][number]
export interface Manifest {
  name: string
  entries: ManifestEntry[]
}

// 工作台叫 validation，平台的 data_split 文件叫 val
const groups = { train: "train", validation: "val", test: "test" } as const

/** 导出与 deeplatform 的 data_split 文件相同的 JSON：dataset 名称和 train、val、test 文件名列表。 */
export function exportSplit(data: DatasetDetail, version: SplitVersion, split: SplitPreview, dataset: string) {
  const roleOf = new Map(split.assignments.map((a) => [a.id, a.role]))
  const json = { dataset, train: [] as string[], val: [] as string[], test: [] as string[] }
  const names = new Set<string>()
  for (const member of data.members) {
    const role = roleOf.get(member.id)
    if (!role || role === "excluded") continue
    // 平台按文件名区分电芯，同名文件视为同一块电芯
    if (names.has(member.name)) throw new Error(`划分中有同名文件 ${member.name}，请在数据集中只保留一份。`)
    names.add(member.name)
    json[groups[role]].push(member.name)
  }
  download(`${downloadPrefix({ name: dataset, createdAt: version.createdAt })}.json`, JSON.stringify(json, null, 2))
}

export interface Imported {
  name: string
  parameters: SplitParameters
  roles: Map<string, Role>
  /** 清单里被排除的电芯及原因。 */
  notes: string[]
}

function object(value: unknown): value is Document {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function report(issues: Set<string>) {
  if (issues.size)
    throw new Error(
      `划分有 ${issues.size} 项问题。${Array.from(issues).slice(0, 8).join("。")}${issues.size > 8 ? "…" : ""}`,
    )
}

/** 与平台的校验一致：dataset 加上 train、val、test 三个列表，不使用的组写空列表。 */
export async function readManifest(file: File): Promise<Manifest> {
  if (file.size > 96 * 1024 * 1024) throw new Error("划分文件超过 96 MiB。")
  let input: unknown
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()))
  } catch {
    throw new Error("请提供 UTF-8 编码的 JSON 划分文件。")
  }
  if (!object(input) || typeof input.dataset !== "string" || !input.dataset.trim() || input.dataset.length > 256)
    throw new Error("划分缺少有效的 dataset 名称。")
  // 检查的是平台的键名：train、val、test
  const keys: string[] = Object.values(groups)
  if (Object.keys(input).some((key) => key !== "dataset" && !keys.includes(key)) || keys.some((key) => !(key in input)))
    throw new Error("划分需包含 dataset 和 train、val、test 三个文件名列表，与 deeplatform 的 data_split 文件相同。")
  const entries: ManifestEntry[] = []
  const names = new Set<string>()
  for (const role of Object.keys(groups) as (keyof typeof groups)[]) {
    const list = input[groups[role]]
    if (!Array.isArray(list)) throw new Error("train、val 和 test 应为文件名数组。")
    for (const file of list) {
      if (typeof file !== "string" || !file || file.length > 255 || /[\\/]/.test(file) || file.includes("\0"))
        throw new Error("划分只记录不含路径的文件名。")
      if (names.has(file)) throw new Error(`清单中重复分配了 ${file}。`)
      names.add(file)
      entries.push({ file, role })
    }
  }
  if (!entries.length) throw new Error("划分中没有电池。")
  if (entries.length > 100000) throw new Error("一次最多导入 100,000 条记录。")
  return { name: input.dataset, entries }
}

/** Membership is portable across mounts. Never use an imported path to open a server file. */
export function importSplit(
  { name, entries }: Manifest,
  data: DatasetDetail,
  selection: Record<number, string>,
): Imported | { conflicts: ImportIssue[] } {
  const index = new Map<string, DatasetMember[]>()
  for (const m of data.members) {
    const group = index.get(m.name) ?? []
    group.push(m)
    index.set(m.name, group)
  }
  const issues = new Set<string>()
  const assigned = new Map<string, Role>()
  const conflicts: ImportIssue[] = []
  const skipped = new Map<string, string[]>()
  const pins: SplitParameters["pins"] = []
  const supervised = entries.some((e) => e.role === "train" || e.role === "validation")
  let inference = false
  for (const [i, { file, role }] of entries.entries()) {
    const found = index.get(file) ?? []
    const member = matchSource(found, selection[i])
    if (!found.length) issues.add(`当前版本缺少 ${file}`)
    else if (!member) {
      conflicts.push({
        index: i,
        file,
        reason: ambiguousSource,
        options: found.map((m) => ({
          id: m.id,
          sourceId: m.sourceId,
          source: m.sourceName,
          path: `${m.group}/${m.name}`,
          cycles: m.cycles,
        })),
      })
    } else if (!available(member, !supervised)) {
      // 平台训练时同样不使用没有标签或信号不可用的电芯：排除并提示
      const reason = supervised && member.cycles === null ? "没有有效 EOL" : "信号不可用"
      skipped.set(reason, [...(skipped.get(reason) ?? []), file])
      assigned.set(member.id, "excluded")
      pins.push({ id: member.id, role: "excluded" })
    } else {
      if (member.cycles === null) inference = true
      assigned.set(member.id, role)
      pins.push({ id: member.id, role })
    }
  }
  report(issues)
  if (conflicts.length) return { conflicts }
  // 清单未列出的成员排除；列出的成员固定各自的用途
  for (const { id } of data.members) {
    if (assigned.has(id)) continue
    assigned.set(id, "excluded")
    pins.push({ id, role: "excluded" })
  }
  const parameters: SplitParameters = { ...defaultParameters, mode: inference ? "inference" : "manual", pins }
  const notes = [...skipped].map(([reason, names]) =>
    names.length > 5
      ? `共 ${names.length} 块电芯${reason}，已排除（${names.slice(0, 5).join("、")} 等）。`
      : `电芯 ${names.join("、")} ${reason}，已排除。`,
  )
  return { name, parameters, roles: assigned, notes }
}
