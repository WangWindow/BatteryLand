import type { FromSchema } from "json-schema-to-ts"
import { type RoleCounts, roles, saveDatasetSchema } from "./datasets"

const text = { type: "string", minLength: 1, maxLength: 255 } as const
// 与 deeplatform 的 data_split 文件相同：每项只有文件名和用途，按文件名在已登记的数据源中匹配
const member = {
  type: "object",
  additionalProperties: false,
  required: ["file", "role"],
  properties: {
    file: text,
    role: { enum: roles },
    selected: { type: "string", pattern: "^[a-f0-9]{32}$" },
  },
} as const
export const importSchema = {
  type: "object",
  additionalProperties: false,
  required: ["entries", "inference"],
  properties: {
    inference: { type: "boolean" },
    entries: { type: "array", minItems: 1, maxItems: 100000, items: member },
  },
} as const
export const createImportSchema = {
  ...importSchema,
  required: ["entries", "inference", "name", "signature"],
  properties: {
    ...importSchema.properties,
    name: saveDatasetSchema.properties.name,
    signature: saveDatasetSchema.properties.key,
  },
} as const
export type ImportRequest = FromSchema<typeof importSchema>
export type CreateImport = FromSchema<typeof createImportSchema>
export interface ImportIssue {
  index: number
  file: string
  reason: string
  options: { id: string; sourceId: string; source: string; path: string; cycles: number | null; issue?: string }[]
}
/** A DeepPlatform split records basenames only. Never guess between different signals or conflicting labels. */
export function matchSource<T extends { id: string; digest: string | null; cycles: number | null }>(
  files: readonly T[],
  selected?: string,
) {
  if (selected) return files.find((item) => item.id === selected)
  const first = files[0]
  if (!first || files.some((item) => item.digest !== first.digest)) return
  const labelled = files.find((item) => item.cycles !== null)
  if (labelled && files.some((item) => item.cycles !== null && item.cycles !== labelled.cycles)) return
  return labelled ?? first
}

export const ambiguousSource = "同名文件的内容或 EOL 不同，请选择来源。"

export interface ImportPreview {
  counts: RoleCounts
  issues: ImportIssue[]
  signature: string
  blockers: string[]
  warnings: string[]
}
