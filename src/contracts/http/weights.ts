import type { FromSchema } from "json-schema-to-ts"
import { models, type NetworkConfig, type NumericKey, numberFields } from "./experiments"
import type { ModelState } from "./models"
import type { SourceModel } from "./transfer"

export const weightFormats = ["npz", "safetensors", "pth", "pt"] as const
export function weightFormat(name: string) {
  if (!name || name.length > 240 || /[/\\\p{Cc}]/u.test(name)) return
  return weightFormats.find((type) => name.length > type.length + 1 && name.toLowerCase().endsWith(`.${type}`))
}
export const weightFileHint = "请上传 32 MiB 以内的 NPZ、safetensors 或纯张量权重 .pt / .pth 文件。"

export const architectureKeys = [
  "early_cycles",
  "points_per_cycle",
  "width",
  "inner_width",
  "cycle_layers",
  "sequence_layers",
  "attention_heads",
  "dropout",
] as const
export type ArchitectureKey = (typeof architectureKeys)[number]
export type SourceNetwork = Omit<NetworkConfig, "split_id" | "dataset_version_id"> &
  Partial<Pick<NetworkConfig, "split_id" | "dataset_version_id">>

function numberSpec(key: NumericKey) {
  const field = numberFields[key]
  return {
    type: key === "dropout" ? "number" : "integer",
    minimum: field.min,
    maximum: field.max,
    ...(field.step === 2 ? { multipleOf: 2 } : {}),
  } as const
}
export const architectureSchema = {
  type: "object",
  additionalProperties: false,
  required: ["model", ...architectureKeys],
  properties: {
    model: { enum: models },
    early_cycles: numberSpec("early_cycles"),
    points_per_cycle: numberSpec("points_per_cycle"),
    width: numberSpec("width"),
    inner_width: numberSpec("inner_width"),
    cycle_layers: numberSpec("cycle_layers"),
    sequence_layers: numberSpec("sequence_layers"),
    attention_heads: numberSpec("attention_heads"),
    dropout: numberSpec("dropout"),
  },
} as const
export type Architecture = Pick<NetworkConfig, ArchitectureKey | "model">
const name = { type: "string", minLength: 1, maxLength: 80 } as const
const note = { type: "string", maxLength: 2000 } as const
const token = { type: "string", pattern: "^[a-f0-9]{64}$" } as const
export const updateWeightSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "note", "key"],
  properties: { name, note, key: token },
} as const
export const uploadWeightSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "note", "architecture", "normalization"],
  properties: {
    name,
    note,
    architecture: architectureSchema,
    normalization: { enum: ["embedded", "scaled", "identity", "finetune"] },
    mean: { type: "number", minimum: -1e9, maximum: 1e9 },
    scale: { type: "number", exclusiveMinimum: 0, maximum: 1e9 },
    origin: { type: "string", pattern: "^[a-f0-9-]{36}$" },
  },
} as const
export interface UploadWeight {
  name: string
  note: string
  architecture: Architecture
  normalization: (typeof uploadWeightSchema.properties.normalization.enum)[number]
  mean?: number
  scale?: number
  origin?: string
}
export type UpdateWeight = FromSchema<typeof updateWeightSchema>
export interface WeightMetadata {
  key: string
  note: string
  file: string
  digest: string
  bytes: number
  createdAt: number
  state: ModelState
  message: string
  normalization: UploadWeight["normalization"]
  mean?: number
  scale?: number
  origin?: string
  runNumber?: number
}
export interface WeightReferences {
  key: string
  experiments: { id: string; name: string }[]
  runs: { id: string; name: string; number: number }[]
}
export function sourceLabel(source: Pick<SourceModel, "number" | "external">) {
  return (source.external ? "W" : "R") + source.number
}
export function needsScale(source?: Pick<SourceModel, "external">) {
  return source?.external?.normalization === "finetune"
}
