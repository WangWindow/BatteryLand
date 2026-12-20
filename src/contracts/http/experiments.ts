import type { FromSchema } from "json-schema-to-ts"
import type { Extensions } from "./components"
import type { IncludedRole, RoleCounts } from "./datasets"
import type { Device } from "./devices"
import type { FederationOptions } from "./federation"
import catalog from "./modelCatalog.json" with { type: "json" }
import type { CheckpointName } from "./models"
import type { RunState } from "./runs"
import type { TransferOptions } from "./transfer"

export type ModelName = keyof typeof catalog | (string & { readonly registeredModel: unique symbol })
export const modelCatalog: Partial<Record<string, { description: string; attention: boolean }>> = catalog
export const models = Object.keys(modelCatalog) as [keyof typeof catalog, ...(keyof typeof catalog)[]]

export const numberFields = {
  early_cycles: { label: "前 N 条循环记录", min: 1, max: 200, step: 1, initial: 20 },
  points_per_cycle: { label: "每圈采样点", min: 16, max: 512, step: 2, initial: 64 },
  width: { label: "隐藏维度", min: 8, max: 128, step: 2, initial: 32 },
  inner_width: { label: "前馈层宽度", min: 8, max: 512, step: 1, initial: 64 },
  cycle_layers: { label: "圈内层数", min: 1, max: 6, step: 1, initial: 2 },
  sequence_layers: { label: "跨圈层数", min: 1, max: 6, step: 1, initial: 2 },
  attention_heads: { label: "注意力头数", min: 1, max: 8, step: 1, initial: 4 },
  dropout: { label: "Dropout", min: 0, max: 0.8, step: 0.05, initial: 0.15 },
  epochs: { label: "训练轮数", min: 1, max: 500, step: 1, initial: 20 },
  batch_size: { label: "批次大小", min: 1, max: 64, step: 1, initial: 8 },
  learning_rate: { label: "学习率", min: 0.000001, max: 0.1, step: 0.0001, initial: 0.001 },
  seed: { label: "随机种子", min: 0, max: 2147483647, step: 1, initial: 42 },
} as const

export type NumericKey = keyof typeof numberFields
export const numericKeys = Object.keys(numberFields) as NumericKey[]
type BaseConfig = {
  extensions?: Extensions
  schema_version: 1
  metrics?: MetricSpec[]
  dataset_version_id: string
  split_id: string
  target_task_type: "eol"
  early_cycles: number
  points_per_cycle: number
  /** 只出现在接入平台配置之前的运行记录里。MC Dropout 区间不再是实验配置的一部分。 */
  mc_samples?: number
}
export interface TrainingComponents {
  optimizer: "adamBuilder" | "adamWBuilder"
  weightDecay: number
  scheduler?: { maxLr: number; pctStart: number }
  loss: "mse" | "mae"
  earlyStop?: EarlyStop
  earlyStopLP?: EarlyStop
  saveStoppingCheckpoint?: boolean
  batchLogInterval?: number
}
export interface EarlyStop {
  monitor: string
  whichIsBetter?: "less" | "higher"
  enabled?: boolean
  patience: number
  leastEpoch: number
  delta: number
}
export interface MetricSpec {
  /** Output key in validate.params.used_metric, which can differ from the component name. */
  name: string
  component?: string
  type: "mae" | "rmse" | "mape" | "mse" | "accuracy"
  k?: number
}
export type NetworkConfig = BaseConfig & { model: ModelName; device: Device; components?: TrainingComponents } & Record<
    NumericKey,
    number
  >
export type TrainingConfig = NetworkConfig &
  (TransferOptions | FederationOptions | { source_run_id?: never; federated_strategy?: never })
export type EvaluationRole = "validation" | "test"
type Evaluation = BaseConfig & { model_sha256: string; evaluation_role?: EvaluationRole }
export type InferenceConfig = Evaluation & {
  model: "ONNX"
  device: "cpu"
  model_asset_id: string
}
export type WeightEvaluation = Evaluation & {
  model: ModelName
  device: Device
  weight_run_id: string
  checkpoint: CheckpointName
}
export type EvaluationConfig = InferenceConfig | WeightEvaluation
export type ExperimentConfig = TrainingConfig | EvaluationConfig

export function isOnnx(config?: ExperimentConfig): config is InferenceConfig {
  return config?.model === "ONNX" && "model_asset_id" in config
}
export function isWeightEvaluation(config?: ExperimentConfig): config is WeightEvaluation {
  return !!config && "weight_run_id" in config
}
export function isEvaluation(config?: ExperimentConfig): config is EvaluationConfig {
  return config?.model === "ONNX" || isWeightEvaluation(config)
}
/** Old ONNX configurations always used the test group. */
export function evaluationRole(config: ExperimentConfig): EvaluationRole {
  return isEvaluation(config) ? (config.evaluation_role ?? "test") : "test"
}
export function evaluationLabel(config: ExperimentConfig) {
  return evaluationRole(config) === "validation" ? "验证" : "测试"
}

export interface Binding {
  dataset: string
  version: number
  split: number
  counts: RoleCounts
}

export interface ObservationSummary {
  minEol: number | null
  minRecords: number | null
  rawLimit: number | null
  invalid: number
}

export interface SampleSummary extends ObservationSummary {
  training: number
}

export interface Partition extends Binding, ObservationSummary {
  /** counts 是本次窗口可用的数量，skipped 只统计因 EOL 被跳过的成员。 */
  skipped: Record<IncludedRole, number>
  /** 划分在实验配置 datafactory.params.dataset 中使用的名称，创建后不再改变。 */
  binding: string
  splitName: string
  versionId: string
  id: string
  unlabelled: number
  overlap?: number
}

export const experimentKinds = { train: "模型训练", evaluate: "模型评估", transfer: "迁移学习", federated: "联邦模拟" }
export type ExperimentKind = keyof typeof experimentKinds

export interface Experiment extends Binding {
  componentPins: string
  kind: ExperimentKind
  versionId: string
  splitId: string
  splitName: string
  /** 用户提交的主任务。单独发起的迁移对照不参与主任务的状态汇总。 */
  runs: number
  controls: number
  controlsRunning: number
  completed: number
  planned: number
  runId: string | null
  submittedAt: number | null
  epoch: number | null
  epochs: number | null
  state: RunState | null
  running: number
  id: string
  name: string
  revision: number
  yaml: string
  model: ExperimentConfig["model"]
  archived: boolean
  updatedAt: number
}

export interface Revision {
  revision: number
  action: "create" | "edit" | "archive" | "restore" | "retained" | "run"
  at: number
  name: string | null
  dataset: string
  version: number
  split: number
  model: Experiment["model"]
  runs: number
  runId: string | null
  runNumber: number | null
}

const revision = { type: "integer", minimum: 1 } as const
export const experimentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "yaml"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    yaml: { type: "string", minLength: 1, maxLength: 16384 },
    componentPins: { type: "string", maxLength: 2048 },
    revision,
  },
} as const
export type SaveExperiment = FromSchema<typeof experimentSchema>

/** Distinct cells across the proposed runs, counted by their assigned use. */
export interface ValidationSummary {
  counts: Pick<RoleCounts, "train" | "validation" | "test">
  unlabelled: number
  /** 记录少于观察窗口的电芯数，平台为缺失的循环补零。 */
  short: number
  /** EOL 不超过观察窗口、被平台跳过而不参与本次实验的电芯数。 */
  skipped: number
  /** 其中前几块的名称、EOL 和用途。 */
  skippedExamples: string[]
  /** 观察窗口缩短到这个值以内时，这些电芯都能参与；没有被排除的电芯时为 null。 */
  skippedWindow: number | null
  clients: number
  runs: number
  signature: string
}

export const archiveSchema = {
  type: "object",
  additionalProperties: false,
  required: ["archived", "revision"],
  properties: { revision, archived: { type: "boolean" } },
} as const
export type ArchiveExperiment = FromSchema<typeof archiveSchema>

export const submissionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["revision", "key", "trusted"],
  properties: {
    revision,
    key: { type: "string", pattern: "^[a-f0-9-]{36}$" },
    trusted: { const: true },
  },
} as const
export type Submission = FromSchema<typeof submissionSchema>
