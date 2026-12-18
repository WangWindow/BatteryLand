import type { FromSchema } from "json-schema-to-ts"
import type { IncludedRole, RoleCounts } from "./datasets"

const uuid = { type: "string", pattern: "^[a-f0-9-]{36}$" } as const
const ids = { type: "array", items: uuid, uniqueItems: true, minItems: 1, maxItems: 100 } as const
export const mergeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ids"],
  properties: { ids },
} as const
export const createMergeSchema = {
  ...mergeSchema,
  required: ["ids", "signature", "name"],
  properties: {
    ids,
    signature: { type: "string", pattern: "^[a-f0-9]{64}$" },
    name: { type: "string", minLength: 1, maxLength: 80 },
  },
} as const
export type MergeRequest = FromSchema<typeof mergeSchema>
export type CreateMerge = FromSchema<typeof createMergeSchema>
export interface MergeInput {
  id: string
  signature: string
  versionId: string
  dataset: string
  version: number
  split: number
  name: string
  counts: RoleCounts
}
export interface MergeConflict {
  file: string
  origins: { id: string; role: IncludedRole }[]
}
export interface MergePreview {
  signature: string
  counts: RoleCounts
  inputs: MergeInput[]
  conflicts: MergeConflict[]
  duplicates: number
  blockers: string[]
  warnings: string[]
}
export interface CreatedMerge {
  version: string
  split: string
}
export function inputName(item: MergeInput) {
  return `${item.dataset} · D${item.version} / S${item.split} ${item.name}`.trim()
}
