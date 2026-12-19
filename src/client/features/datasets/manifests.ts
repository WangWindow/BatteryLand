import {
  type DatasetDetail,
  type DatasetMember,
  defaultParameters,
  type Role,
  roles,
  type SplitParameters,
  type SplitPreview,
  type SplitVersion,
  splitAlgorithm,
} from "../../../contracts/http/datasets"
import type { ImportRequest } from "../../../contracts/http/splitImport"
import { download } from "../../ui/download"
import { available, relativePath } from "./labels"

const format = "batteryland.split.v1"
const legacyKeys = { train: "train", validation: "val", test: "test" } as const
type Document = Record<string, unknown>
type ManifestEntry = ImportRequest["entries"][number] & { pinned?: boolean }
export interface Manifest {
  name: string
  kind: "BatteryLand" | "BatteryLife"
  entries: ManifestEntry[]
  rule?: Omit<SplitParameters, "pins">
}

export function exportBatteryLife(data: DatasetDetail, version: SplitVersion, split: SplitPreview) {
  const roles = new Map(split.assignments.map((a) => [a.id, a.role]))
  // dataset 与实验配置里的 datafactory.params.dataset 相同，导出的文件可以直接放进平台的 data_split 目录。
  const json = {
    dataset: version.binding,
    train: [] as string[],
    val: [] as string[],
    test: [] as string[],
  }
  const names = new Set<string>()
  for (const member of data.members) {
    const role = roles.get(member.id)
    if (!role || role === "excluded") continue
    if (names.has(member.name)) throw new Error("BatteryLife 只记录文件名，无法区分同名文件。请导出完整清单。")
    names.add(member.name)
    json[legacyKeys[role]].push(member.name)
  }
  download(`${version.binding}.json`, JSON.stringify(json, null, 2))
}

export function exportSplit(data: DatasetDetail, version: SplitVersion, split: SplitPreview) {
  const assignments = new Map(split.assignments.map((a) => [a.id, a]))
  const fixed = new Set(split.parameters.pins.map((p) => p.id))
  const { mode, target_task_type, seed, ratios } = split.parameters
  const json = {
    format,
    algorithm: splitAlgorithm,
    target_task_type,
    dataset: data.version.name,
    dataset_version: data.version.version,
    split_version: version.version,
    dataset_signature: data.version.signature,
    split_signature: version.signature,
    mode,
    seed,
    ratios,
    members: data.members.map((file) => {
      const a = assignments.get(file.id)
      if (!a) throw new Error("划分缺少数据集中的成员。")
      return {
        file: relativePath(file),
        sha256: file.digest,
        cell_id: file.cellId,
        eol: file.cycles,
        raw_label: file.rawLabel,
        label_file: file.labelFile,
        label_key: file.labelKey,
        role: a.role,
        reason: a.reason,
        identity_group: a.groupKey,
        pinned: fixed.has(file.id),
      }
    }),
  }
  download(
    `batteryland-${data.version.id.slice(0, 8)}-D${data.version.version}-S${version.version}.json`,
    JSON.stringify(json, null, 2),
  )
}

interface Imported {
  kind: "BatteryLand" | "BatteryLife"
  name: string
  parameters: SplitParameters
  roles: Map<string, Role>
}

function object(value: unknown): value is Document {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function report(issues: Set<string>) {
  if (issues.size)
    throw new Error(
      `清单有 ${issues.size} 项问题。${Array.from(issues).slice(0, 8).join("。")}${issues.size > 8 ? "…" : ""}`,
    )
}

function legacy(input: Document, name: string): Manifest {
  const keys = Object.keys(input)
  const roles = Object.values(legacyKeys)
  if (
    !("dataset" in input) ||
    !roles.some((key) => key in input) ||
    keys.some((key) => key !== "dataset" && !roles.includes(key as (typeof roles)[number]))
  )
    throw new Error("BatteryLife 清单需包含 dataset，并至少提供 train、val、test 中的一项。")
  const entries: ManifestEntry[] = []
  for (const role of Object.keys(legacyKeys) as (keyof typeof legacyKeys)[]) {
    const list = input[legacyKeys[role]]
    if (list === undefined) continue
    if (!Array.isArray(list)) throw new Error("训练、验证和测试字段应为文件名数组。")
    for (const file of list) {
      if (typeof file !== "string" || !file || file.length > 255 || /[\\/]/.test(file) || file.includes("\0"))
        throw new Error("旧版清单只支持不含路径的文件名。")
      entries.push({ file, role })
    }
  }
  return { kind: "BatteryLife", name, entries }
}

function percent(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100
}

/** Membership is portable across mounts. Never use an imported path to open a server file. */
function native(input: Document, name: string): Manifest {
  if (input.format !== format || input.algorithm !== splitAlgorithm || input.target_task_type !== "eol")
    throw new Error("不支持此清单格式、划分算法或任务类型。")
  const { ratios, seed, mode } = input
  if (
    !object(ratios) ||
    !percent(ratios.train) ||
    !percent(ratios.validation) ||
    !percent(ratios.test) ||
    typeof seed !== "number" ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 2147483647 ||
    (mode !== "random" && mode !== "manual" && mode !== "inference")
  )
    throw new Error("清单中的比例、种子或划分方法无效。")
  if (!Array.isArray(input.members)) throw new Error("清单缺少文件成员。")
  const entries: ManifestEntry[] = []
  for (const row of input.members) {
    if (
      !object(row) ||
      typeof row.file !== "string" ||
      row.file.length > 512 ||
      typeof row.pinned !== "boolean" ||
      typeof row.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      (row.cell_id !== null && typeof row.cell_id !== "string") ||
      (row.eol !== null && typeof row.eol !== "number") ||
      (row.raw_label !== null && typeof row.raw_label !== "number") ||
      (row.label_key !== null && typeof row.label_key !== "string") ||
      (row.label_file !== null && typeof row.label_file !== "string") ||
      !roles.includes(row.role as Role)
    )
      throw new Error("清单成员格式或用途不正确。")
    const slash = row.file.lastIndexOf("/")
    if (slash <= 0 || slash === row.file.length - 1) throw new Error("清单缺少文件夹或文件名。")
    entries.push({
      file: row.file.slice(slash + 1),
      role: row.role as Role,
      pinned: row.pinned,
      snapshot: {
        group: row.file.slice(0, slash),
        digest: row.sha256,
        labels: {
          cellId: row.cell_id,
          cycles: row.eol,
          rawLabel: row.raw_label,
          labelFile: row.label_file,
          labelKey: row.label_key,
        },
      },
    })
  }
  return {
    kind: "BatteryLand",
    name,
    entries,
    rule: {
      mode,
      seed,
      ratios: { train: ratios.train, validation: ratios.validation, test: ratios.test },
      target_task_type: "eol",
    },
  }
}

export async function readManifest(file: File): Promise<Manifest> {
  if (file.size > 96 * 1024 * 1024) throw new Error("清单超过 96 MiB。")
  let input: unknown
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()))
  } catch {
    throw new Error("请提供 UTF-8 编码的 JSON 划分清单。")
  }
  if (!object(input) || typeof input.dataset !== "string" || !input.dataset.trim() || input.dataset.length > 256)
    throw new Error("清单缺少有效的 dataset 名称。")
  const result = "format" in input ? native(input, input.dataset) : legacy(input, input.dataset)
  if (!result.entries.length) throw new Error("划分清单中没有电池。")
  if (result.entries.length > 100000) throw new Error("一次最多导入 100,000 条记录。")
  return result
}

export async function importSplit(file: File, data: DatasetDetail): Promise<Imported> {
  const { name, kind, entries, rule } = await readManifest(file)
  const index = new Map<string, DatasetMember[]>()
  const issues = new Set<string>()
  const assigned = new Map<string, Role>()
  const pins: SplitParameters["pins"] = []
  const supervised = entries.some((e) => e.role === "train" || e.role === "validation")
  for (const m of data.members) {
    const key = rule ? relativePath(m) : m.name
    const group = index.get(key) ?? []
    group.push(m)
    index.set(key, group)
  }
  let inference = false
  for (const { file, role, snapshot, pinned } of entries) {
    const path = snapshot ? `${snapshot.group}/${file}` : file
    const found = index.get(path) ?? []
    const matches = snapshot
      ? found.filter((m) => snapshot.digest === m.digest && snapshot.labels.cellId === m.cellId)
      : found
    const member = matches[0]
    if (!found.length) issues.add(`当前版本缺少 ${path}`)
    else if (!member) issues.add(`内容或编号不符 ${path}`)
    else if (matches.length > 1) issues.add(`跨组同名 ${path}`)
    else if (assigned.has(member.id)) issues.add(`重复分配 ${path}`)
    else if (
      snapshot &&
      (snapshot.labels.cycles !== member.cycles ||
        snapshot.labels.rawLabel !== member.rawLabel ||
        snapshot.labels.labelFile !== member.labelFile ||
        snapshot.labels.labelKey !== member.labelKey)
    )
      issues.add(`标签不符 ${path}`)
    else if (!rule && !available(member, !supervised)) issues.add(`标签或信号不可用 ${path}`)
    else {
      assigned.set(member.id, role)
      if (pinned) pins.push({ id: member.id, role })
      if (!rule && member.cycles === null) inference = true
    }
  }
  if (rule && !issues.size && assigned.size !== data.members.length) issues.add("清单未覆盖当前数据集的全部成员")
  report(issues)
  if (!rule)
    for (const { id } of data.members) {
      const role = assigned.get(id) ?? "excluded"
      assigned.set(id, role)
      pins.push({ id, role })
    }
  const parameters: SplitParameters = rule
    ? { ...rule, pins }
    : { ...defaultParameters, mode: inference ? "inference" : "manual", pins }
  return { kind, name, parameters, roles: assigned }
}
