import type { FromSchema } from "json-schema-to-ts"
import { type FileReview, noReviewFilters, reviewFilters } from "./catalog"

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
    ...reviewFilters,
    relatedTo: { type: "string", pattern: "^[a-f0-9]{32}$" },
    group: { type: "string", maxLength: 255 },
    search: { type: "string", maxLength: 255 },
    filter: { enum: ["all", "matched", "unmatched", "invalid", "duplicates", "sharedNames", "selected"] },
    sort: { enum: ["name", "group", "bytes", "cycles", "modifiedAt"] },
    order: { enum: ["asc", "desc"] },
    page: { type: "integer", minimum: 1, maximum: 100000 },
  },
} as const
export type FileQuery = FromSchema<typeof fileQuerySchema>
export const defaultQuery: FileQuery = {
  ...noReviewFilters,
  group: "",
  search: "",
  filter: "all",
  sort: "name",
  order: "asc",
  page: 1,
}

export const selectedFiles: FileQuery = { ...defaultQuery, filter: "selected" }

export const inspectionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["trusted", "key", "scope"],
  properties: {
    trusted: { const: true },
    query: fileQuerySchema,
    key: { type: "string", pattern: "^[a-f0-9]{64}$" },
    scope: { enum: ["remaining", "all"] },
  },
} as const
export type InspectionRequest = FromSchema<typeof inspectionSchema>

export const bulkSelectionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["query", "mode", "expected"],
  properties: {
    query: fileQuerySchema,
    mode: { enum: ["add", "remove", "replace"] },
    expected: { type: "string", pattern: "^[a-f0-9]{64}$" },
  },
} as const
export type BulkSelection = FromSchema<typeof bulkSelectionSchema>

/** A drag within a page sends only the intersected file IDs. */
const fileSelectionSchema = {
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

/** Folder selection addresses the scanned directory, independent of file pagination. */
export const selectionSchema = {
  oneOf: [
    fileSelectionSchema,
    {
      type: "object",
      additionalProperties: false,
      required: ["folders", "scannedAt", "selected"],
      properties: {
        folders: {
          oneOf: [
            { const: "all" },
            {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 255 },
              minItems: 1,
              maxItems: 100000,
              uniqueItems: true,
            },
          ],
        },
        scannedAt: { type: "integer", minimum: 0 },
        selected: { type: "boolean" },
      },
    },
  ],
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
  origin: "directory" | "upload"
  id: string
  name: string
  scannedAt: number
  issue: string | null
  groups: Group[]
}

export type Distribution = "source" | "standalone"

export interface Library {
  distribution: Distribution
  instance: string
  version: string
  buildId: string
  windows: boolean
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
  review?: FileReview
}

export interface FilePage {
  items: IndexedFile[]
  page: number
  total: number
  /** Selected files within the current filter, across all pages. */
  selected: number
  membership: string
}
