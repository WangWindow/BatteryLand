import type { FromSchema } from "json-schema-to-ts"
import { type RoleCounts, roles, saveDatasetSchema } from "./datasets"

const text = { type: "string", minLength: 1, maxLength: 255 } as const
const label = { type: ["string", "null"], maxLength: 2048 } as const
const number = { type: ["number", "null"] } as const
const member = {
  type: "object",
  additionalProperties: false,
  required: ["file", "role"],
  properties: {
    file: text,
    role: { enum: roles },
    selected: { type: "string", pattern: "^[a-f0-9]{32}$" },
    snapshot: {
      type: "object",
      additionalProperties: false,
      required: ["group", "digest", "labels"],
      properties: {
        group: { ...text, maxLength: 512 },
        digest: saveDatasetSchema.properties.key,
        labels: {
          type: "object",
          additionalProperties: false,
          required: ["cellId", "cycles", "labelKey", "labelFile", "rawLabel"],
          properties: { cellId: label, cycles: number, labelKey: label, labelFile: label, rawLabel: number },
        },
      },
    },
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
  options: { id: string; sourceId: string; source: string; path: string; issue?: string }[]
}
export interface ImportPreview {
  counts: RoleCounts
  issues: ImportIssue[]
  signature: string
  blockers: string[]
  warnings: string[]
}
