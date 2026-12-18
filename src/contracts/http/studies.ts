import type { FromSchema } from "json-schema-to-ts"
import { models } from "./experiments"
import type { ModelState } from "./models"

const id = { type: "string", pattern: "^[a-f0-9-]{36}$" } as const
const hash = { type: "string", pattern: "^[a-f0-9]{64}$" } as const
const keys = { type: "array", items: hash, uniqueItems: true, minItems: 1, maxItems: 128 } as const
const fieldNames = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: 90 },
  uniqueItems: true,
  maxItems: 128,
} as const
const spec = {
  type: "object",
  additionalProperties: false,
  required: [
    "space",
    "sources",
    "targets",
    "stride",
    "limit",
    "level",
    "coverage",
    "seed",
    "points",
    "pool",
    "method",
    "pca",
    "perplexity",
  ],
  properties: {
    space: { enum: ["physical", "model"] },
    sources: keys,
    targets: keys,
    level: { enum: ["cell", "cycle"] },
    stride: { type: "integer", minimum: 1, maximum: 100 },
    limit: { type: "integer", minimum: 0, maximum: 10000 },
    coverage: { type: "number", minimum: 0, maximum: 1 },
    seed: { type: "integer", minimum: 0, maximum: 2147483647 },
    points: { type: "integer", minimum: 1, maximum: 10000 },
    groups: fieldNames,
    exclude: fieldNames,
    fit: { enum: ["all", "source"] },
    pool: { type: "integer", minimum: 0, maximum: 4096 },
    pca: { type: "integer", minimum: 2, maximum: 256 },
    method: { enum: ["pca", "tsne"] },
    perplexity: { type: "number", minimum: 1, maximum: 100 },
    random: { enum: models },
    weights: {
      type: "object",
      additionalProperties: false,
      required: ["id", "checkpoint", "digest"],
      properties: { id, checkpoint: { enum: ["best.npz", "last.npz"] }, digest: hash },
    },
  },
} as const
export const planStudySchema = spec
export const createStudySchema = {
  type: "object",
  additionalProperties: false,
  required: ["spec", "key", "trusted", "name"],
  properties: {
    spec,
    key: hash,
    trusted: { const: true },
    name: { type: "string", minLength: 1, maxLength: 100 },
  },
} as const
export type StudySpec = FromSchema<typeof spec>
export type CreateStudy = FromSchema<typeof createStudySchema>
export interface StudyGroup {
  key: string
  name: string
  category: "folder" | "version" | "split"
  count: number
}
export interface StudyPlan {
  key: string
  count: number
  cached: number
  duplicates: number
  bytes: number
  sources: number
  targets: number
  groups: (StudyGroup & { cached: number })[]
  network?: string
}
export type StudyState = ModelState
export interface Study {
  id: string
  name: string
  state: StudyState
  message: string
  spec: StudySpec
  network?: string
  createdAt: number
  finishedAt: number | null
  total: number
  completed: number
  reused: number
  failed: number
}
export interface StudyIssue {
  cell: string
  reason: string
}
export interface SampleGroup {
  name: string
  key: string
  source: boolean
  cells: number
  cycles: number
  temperature: number | null
  nominal: number | null
  samples: number
}
export interface FeatureStats {
  n: number
  mean: number
  median: number
  std: number
  min: number
  max: number
  q1: number
  q3: number
}
export interface FeatureDiff {
  name: string
  group: string
  source: FeatureStats | null
  target: FeatureStats | null
  delta: number | null
  smd: number | null
  importance: number | null
}
export interface FeatureDistribution {
  key: string
  stats: FeatureStats | null
  counts: number[]
}
export interface FeatureProfile extends FeatureDiff {
  edges: number[]
  distributions: FeatureDistribution[]
  loading: [number, number]
}
export interface StudyPoint {
  x: number
  y: number
  group: string
  cell: string
  file: string
  sourceId: string
  cycle: number | null
  position: number | null
  digest: string
}
export interface StudyReport {
  groups: SampleGroup[]
  method: "tsne" | "pca"
  dimensions: number
  explained: number[]
  samples: number
  points: StudyPoint[]
  features: FeatureProfile[]
  dropped: { name: string; reason: string }[]
  pairs: { source: string; target: string; distance: number | null; features: number; top: string[] }[]
  warnings: string[]
  network?: string
  model?: {
    threshold: number | null
    dimensions: number
    pool: number
    pca: number
    perplexity: number | null
    similarities: {
      target: string
      distance: number | null
      nearest: number | null
      outside: number | null
      count: number
    }[]
    matches: {
      target: string
      source: string
      targetCell: string
      sourceCell: string
      distance: number
      outside: boolean | null
    }[]
  }
}
export interface StudyDetail extends Study {
  report: StudyReport | null
  issues: StudyIssue[]
  groups: StudyGroup[]
}
