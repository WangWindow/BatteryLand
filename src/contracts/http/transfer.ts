import type { FromSchema } from "json-schema-to-ts"
import { experimentYamlSchema, type NetworkConfig } from "./experiments"
import type { Participant } from "./federation"
import type { WeightImport } from "./modelImports"
import type { CheckpointName } from "./models"

export const strategies = ["head", "full", "staged"] as const
export type Strategy = (typeof strategies)[number]
export const controlMethods = ["direct", "scratch"] as const
export type ControlMethod = (typeof controlMethods)[number]
export type TransferMethod = ControlMethod | Strategy

export const controlSchema = {
  type: "object",
  additionalProperties: false,
  required: ["method", "trusted"],
  properties: {
    method: { enum: controlMethods },
    trusted: { const: true },
    retryOf: { type: "string", maxLength: 36 },
  },
} as const
export type ControlRequest = FromSchema<typeof controlSchema>

export interface TransferOptions {
  source_run_id: string
  source_checkpoint: CheckpointName
  source_sha256: string
  transfer_strategies: Strategy[]
  /** Omit for the whole training pool after applying the observation window. */
  target_train_sizes?: number[]
  head_epochs: number
  seed_repeats?: number
  source_cycles?: number
}
export type TransferConfig = NetworkConfig & TransferOptions
/** 可用作模型特征来源的网络结构，不绑定数据集版本和划分。 */
export type SourceNetwork = Omit<NetworkConfig, "split_id" | "dataset_version_id"> &
  Partial<Pick<NetworkConfig, "split_id" | "dataset_version_id">>
export interface Trial {
  series: string
  sourceNumber: number
  importedSource?: boolean
  method: TransferMethod
  trainCount: number
  seed?: number
}
export interface WeightRef {
  name: CheckpointName
  digest: string
  bytes: number
  epoch: number | null
}
/** 平台保存的 checkpoint：有验证组时是验证最佳轮次，否则是末轮。 */
export function weightLabel(epoch: number | null, federated = false) {
  return epoch === null ? "导入权重" : `${federated ? "Round" : "Epoch"} ${epoch}`
}

export interface SourceModel {
  id: string
  imported?: WeightImport
  createdAt: number
  splitName: string
  clients?: Participant[]
  number: number
  name: string
  labels?: { mean: number; scale: number }
  config: SourceNetwork
  dataset: string
  version: number
  split: number
  weights: WeightRef[]
}

export interface Distribution {
  valid: number
  median: number | null
  low: number | null
  high: number | null
  histogram: number[]
}
export interface Difference {
  name: string
  source: Distribution
  target: Distribution
  distance: number | null
  bounds: [number, number] | null
}
export interface Domain {
  members: number
  materials: Record<string, number>
}
export interface Diagnosis {
  source: Domain
  target: Domain
  numeric: Difference[]
}
export const analysisSchema = {
  type: "object",
  additionalProperties: false,
  required: ["yaml", "size", "trusted"],
  properties: {
    yaml: experimentYamlSchema,
    size: { type: "integer", minimum: 1, maximum: 100000 },
    trusted: { const: true },
  },
} as const
export type AnalyzeDomains = FromSchema<typeof analysisSchema>

export interface Projection {
  coordinates: { id: string; name: string; domain: "source" | "target"; x: number; y: number }[]
  explained: [number, number]
  early: Difference[]
  embedding: Difference[]
  sourceCount: number
  targetCount: number
  digest: string
  split: string
  seed: number
  size: number
  cycles: number
  points: number
  version: string
}
export interface Analysis {
  id: string
  state: "queued" | "preparing" | "ready" | "interrupted" | "cancelled" | "failed"
  message: string
  result: Projection | null
}
