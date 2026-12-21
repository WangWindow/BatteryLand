import type { FromSchema } from "json-schema-to-ts"
import type { CellProfile } from "../compute/signals"
import { type FileQuery, fileQuerySchema } from "./data"
import type { MergeInput } from "./merge"

/** The supervised label supplied by the current BatteryLife reader. */
export const predictionTarget = { type: "eol", unit: "圈" } as const

const token = { type: "string", pattern: "^[a-f0-9]{64}$" } as const
const id = { type: "string", pattern: "^[a-f0-9-]{36}$" } as const
const fileId = { type: "string", pattern: "^[a-f0-9]{32}$" } as const
const note = { type: "string", maxLength: 2000 } as const
export const noteSchema = {
  type: "object",
  additionalProperties: false,
  required: ["previous", "note"],
  properties: { previous: note, note },
} as const
export type UpdateDatasetNote = FromSchema<typeof noteSchema>
export type DatasetAttributes = Record<string, CellProfile["metadata"]>
export const saveDatasetSchema = {
  type: "object",
  additionalProperties: false,
  required: ["sourceId", "key", "query"],
  properties: {
    sourceId: id,
    key: token,
    name: { type: "string", minLength: 1, maxLength: 80 },
    datasetId: id,
    note,
    query: fileQuerySchema,
  },
} as const
export type SaveDataset = FromSchema<typeof saveDatasetSchema>

export const restoreSelectionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key"],
  properties: { key: token },
} as const
export const restoreSourceSchema = { ...restoreSelectionSchema, properties: { key: token, sourceId: id } } as const
export type RestoreSource = FromSchema<typeof restoreSourceSchema>
export type RestoreSelection = FromSchema<typeof restoreSelectionSchema>

export const renameSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "previous"],
  properties: { name: saveDatasetSchema.properties.name, previous: { type: "string", maxLength: 80 } },
} as const
export type Rename = FromSchema<typeof renameSchema>

export interface VersionRef {
  id: string
  version: number
}

export function splitLabel(split: number, name?: string, dataset?: string) {
  return name?.trim() || (split === 1 ? dataset || "默认划分" : `划分 ${split}`)
}

export function partitionLabel(item: { dataset: string; version: number; split: number; splitName?: string }) {
  const name = splitLabel(item.split, item.splitName, item.dataset)
  const label = name === item.dataset || name.startsWith(`${item.dataset} · `) ? name : `${item.dataset} · ${name}`
  return item.version > 1 ? `${label} · 第 ${item.version} 版` : label
}

export type PartitionSummary = Pick<SplitVersion, "id" | "version" | "name" | "counts" | "mode">
export interface DatasetSummary extends DatasetVersion {
  partitions: PartitionSummary[]
}

export interface SavedVersion extends VersionRef {
  reused: boolean
}
export interface DatasetVersion extends VersionRef {
  datasetId: string
  note: string
  name: string
  sourceId: string
  sourceName: string
  createdAt: number
  scannedAt: number
  signature: string
  files: number
  labelled: number
  contents: number
  splits: number
}

export type MemberState = "current" | "removed" | "unverified" | "changed" | "relabelled"
export interface DatasetMember {
  id: string
  sourceId: string
  sourceName: string
  group: string
  name: string
  bytes: number
  digest: string
  cycles: number | null
  labelFile: string | null
  labelKey: string | null
  rawLabel: number | null
  cellId: string | null
  material: string
  nominalAh: number | null
  records: number
  rawLimit: number | null
  points: number
  problems: number
  unreadableSignal: boolean
  state: MemberState
}

export interface DatasetDetail {
  mergedFrom?: MergeInput[]
  version: DatasetVersion
  members: DatasetMember[]
  sourcePresent: boolean
  selectionView: FileQuery
  splits: SplitVersion[]
}

export const roles = ["train", "validation", "test", "excluded"] as const
export type Role = (typeof roles)[number]
export const roleLabels = { train: "训练", validation: "验证", test: "测试", excluded: "排除" } satisfies Record<
  Role,
  string
>
export type IncludedRole = Exclude<Role, "excluded">
export const includedRoles: IncludedRole[] = ["train", "validation", "test"]
export const splitAlgorithm = "batteryland.eol.v1"
const percent = { type: "integer", minimum: 0, maximum: 100 } as const
export const splitSchema = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "target_task_type", "seed", "ratios", "pins"],
  properties: {
    mode: { enum: ["random", "manual", "inference"] },
    target_task_type: { const: predictionTarget.type },
    seed: { type: "integer", minimum: 0, maximum: 2147483647 },
    ratios: {
      type: "object",
      additionalProperties: false,
      required: ["train", "validation", "test"],
      properties: { train: percent, validation: percent, test: percent },
    },
    pins: {
      type: "array",
      maxItems: 100000,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "role"],
        properties: { id: fileId, role: { enum: roles } },
      },
    },
  },
} as const
export const saveSplitSchema = {
  type: "object",
  additionalProperties: false,
  required: ["parameters", "signature"],
  properties: { parameters: splitSchema, signature: token, name: saveDatasetSchema.properties.name },
} as const
export const updateSplitSchema = {
  ...saveSplitSchema,
  required: ["parameters", "signature", "previous"],
  properties: { ...saveSplitSchema.properties, previous: token },
} as const
export type UpdateSplit = FromSchema<typeof updateSplitSchema>

export type SplitParameters = FromSchema<typeof splitSchema>
export type SaveSplit = FromSchema<typeof saveSplitSchema>
export const defaultParameters: SplitParameters = {
  mode: "random",
  target_task_type: predictionTarget.type,
  seed: 42,
  ratios: { train: 70, validation: 15, test: 15 },
  pins: [],
}

export const inferenceParameters: SplitParameters = { ...defaultParameters, mode: "inference" }

export type SplitReason =
  | "inference"
  | "random"
  | "pinned"
  | "duplicate"
  | "identity"
  | "missingLabel"
  | "invalidLabel"
  | "missingSignal"
  | "conflict"
  | "unassigned"
export interface Assignment {
  id: string
  role: Role
  reason: SplitReason
  groupKey: string
}
export type RoleCounts = Record<Role, number>
export const missingGroups = (counts: RoleCounts) => includedRoles.filter((role) => !counts[role])

export interface SplitPreview {
  parameters: SplitParameters
  assignments: Assignment[]
  counts: RoleCounts
  signature: string
  /** Extra eligible cells needed to populate all non-zero groups. */
  missingCells?: number
  blockers: string[]
  warnings: string[]
}
export interface SplitVersion extends VersionRef {
  name: string
  /** 实验配置 datafactory.params.dataset 使用的名称，创建后不再改变。 */
  binding: string
  mode: SplitParameters["mode"]
  experiments: number
  analyses: number
  runs: number
  /** Editing must preserve the previous members for a saved revision or result. */
  retained: number
  createdAt: number
  counts: RoleCounts
  signature: string
}

/** 归档和历史修订只使用成员快照，不锁住当前划分。 */
export function splitUsage(split: Pick<SplitVersion, "experiments" | "runs" | "analyses">) {
  const experiments = split.experiments ? `${split.experiments} 个实验` : split.runs ? "实验任务" : ""
  return [experiments, split.analyses && `${split.analyses} 个域诊断`].filter(Boolean).join("、")
}
