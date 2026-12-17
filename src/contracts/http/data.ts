import type { FromSchema } from "json-schema-to-ts"

export const registerSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: { path: { type: "string", minLength: 1, maxLength: 4096 } },
} as const
export type Registration = FromSchema<typeof registerSchema>

export const pageSize = 50
export const fileQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["group", "search", "filter", "sort", "order", "page"],
  properties: {
    group: { type: "string", maxLength: 255 },
    search: { type: "string", maxLength: 255 },
    filter: { enum: ["all", "matched", "unmatched", "invalid", "duplicates", "selected"] },
    sort: { enum: ["name", "group", "bytes", "cycles", "modifiedAt"] },
    order: { enum: ["asc", "desc"] },
    page: { type: "integer", minimum: 1, maximum: 100000 },
  },
} as const
export type FileQuery = FromSchema<typeof fileQuerySchema>
export const defaultQuery: FileQuery = { group: "", search: "", filter: "all", sort: "name", order: "asc", page: 1 }

/** Only the visible page can be selected in bulk. Clearing a source is a separate operation. */
export const selectionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ids", "selected"],
  properties: {
    ids: {
      type: "array",
      items: { type: "string", pattern: "^[a-f0-9]{32}$" },
      uniqueItems: true,
      minItems: 1,
      maxItems: pageSize,
    },
    selected: { type: "boolean" },
  },
} as const
export type Selection = FromSchema<typeof selectionSchema>

/** Counts refer to indexed paths, not unique physical cells or content hashes. */
export interface Group {
  name: string
  files: number
  matched: number
  invalid: number
  duplicates: number
  selected: number
  bytes: number
}

export interface Source {
  id: string
  name: string
  scannedAt: number
  issue: string | null
  groups: Group[]
}

export interface Library {
  instance: string
  version: string
  suggestedPath: string | null
  sources: Source[]
}

/** A non-positive label remains available for inspection but is never treated as a life estimate. */
export interface IndexedFile {
  id: string
  group: string
  name: string
  bytes: number
  modifiedAt: number
  cycles: number | null
  labelFile: string | null
  labelKey: string | null
  rawLabel: number | null
  copies: number
  selected: boolean
}

export interface FilePage {
  items: IndexedFile[]
  page: number
  total: number
}
