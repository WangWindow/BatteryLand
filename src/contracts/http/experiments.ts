import type { FromSchema } from "json-schema-to-ts"
import type { Extensions, MetricDisplay } from "./components"
import { type IncludedRole, predictionTarget, type RoleCounts } from "./datasets"
import type { Device } from "./devices"
import type { FederationOptions } from "./federation"
import type { CheckpointName, Precision } from "./models"
import type { RunState } from "./runs"
import type { TransferOptions } from "./transfer"

export type ModelName = string

export function baselineName(partition?: string) {
  return [partition, `${predictionTarget.type.toUpperCase()} 基线`].filter(Boolean).join(" · ")
}

export const experimentYamlSchema = { type: "string", minLength: 1, maxLength: 16 * 1024 } as const
export const yamlLimit = experimentYamlSchema.maxLength

export const numberFields = {
  early_cycles: { label: "前 N 条循环记录", min: 1, max: 200, step: 1, initial: 20 },
  points_per_cycle: { label: "每圈采样点", min: 16, max: 512, step: 2, initial: 64 },
  width: { label: "隐藏维度", min: 8, max: 128, step: 2, initial: 32 },
  inner_width: { label: "前馈层宽度", min: 8, max: 512, step: 1, initial: 64 },
  cycle_layers: { label: "圈内层数", min: 1, max: 6, step: 1, initial: 2 },
  sequence_layers: { label: "跨圈层数", min: 1, max: 6, step: 1, initial: 2 },
  attention_heads: { label: "注意力头数", min: 1, max: 8, step: 1, initial: 4 },
  dropout: { label: "Dropout", min: 0, max: 0.8, step: 0.05, initial: 0.15 },
  epochs: { label: "Epochs", min: 1, max: 500, step: 1, initial: 20 },
  batch_size: { label: "Batch Size", min: 1, max: 64, step: 1, initial: 8 },
  learning_rate: { label: "学习率", min: 0.000001, max: 0.1, step: 0.0001, initial: 0.001 },
  seed: { label: "Seed", min: 0, max: 4294967295, step: 1, initial: 42 },
} as const

export type NumericKey = keyof typeof numberFields
export const numericKeys = Object.keys(numberFields) as NumericKey[]
type BaseConfig = {
  pretrain_path?: string
  extensions?: Extensions
  /** Provider arguments needed to reopen a model with the same input layout. */
  platform?: {
    task?: string
    factory: {
      type: string
      params: Record<string, unknown>
      inputs?: string[]
      preprocessing?: string
      channels?: string[]
      capabilities?: string[]
    }
    modelParams: Record<string, unknown>
    headParameters?: string[]
    shortWindow?: boolean
    validate?: string
  }
  schema_version: 1
  metrics?: MetricSpec[]
  dataset_version_id: string
  split_id: string
  target_task_type: typeof predictionTarget.type
  early_cycles: number
  points_per_cycle: number
  /** 只出现在接入平台配置之前的运行记录里。MC Dropout 区间不再是实验配置的一部分。 */
  mc_samples?: number
}
export interface TrainingComponents {
  loss?: string
  lossParams?: Record<string, unknown>
  earlyStop?: EarlyStop
  earlyStopLP?: EarlyStop
  saveStoppingCheckpoint?: boolean
}
export interface EarlyStop {
  monitor: string
  whichIsBetter?: "less" | "higher"
  enabled?: boolean
}
export interface MetricSpec {
  /** Output key in validate.params.used_metric, which can differ from the component name. */
  name: string
  component?: string
  /** Source version for a user-defined metric, recovered from the run’s pinned module. */
  sourceDigest?: string
  type: string
  /** Older snapshots stored the relative tolerance outside params. */
  k?: number
  params?: Record<string, unknown>
  display?: MetricDisplay
}
export type NetworkConfig = BaseConfig & { model: ModelName; device: Device; components?: TrainingComponents } & Record<
    NumericKey,
    number
  >
export type TrainingConfig = NetworkConfig &
  (TransferOptions | FederationOptions | { source_run_id?: never; federated_strategy?: never })
export type EvaluationRole = "validation" | "test"
type Evaluation = BaseConfig & { model_sha256: string; evaluation_role?: EvaluationRole }
/** The asset identifies the graph. Its file digest and export metadata are resolved by the server. */
export type InferenceConfig = Evaluation & {
  model: ModelName
  device: Device
  model_asset_id: string
  export_model?: string
  precision?: Precision
  manifest_sha256?: string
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
  return !!config && "model_asset_id" in config
}
export function isWeightEvaluation(config?: ExperimentConfig): config is WeightEvaluation {
  return !!config && "weight_run_id" in config
}
export function isEvaluation(config?: ExperimentConfig): config is EvaluationConfig {
  return isOnnx(config) || isWeightEvaluation(config)
}
export function modelLabel(config: ExperimentConfig) {
  return isOnnx(config)
    ? [config.export_model, config.model, config.precision?.toUpperCase()].filter(Boolean).join(" · ")
    : config.model
}
/** Old ONNX configurations always used the test group. */
export function evaluationRole(config: ExperimentConfig): EvaluationRole {
  return isEvaluation(config) ? (config.evaluation_role ?? "test") : "test"
}
export function evaluationLabel(config: ExperimentConfig) {
  return evaluationRole(config) === "validation" ? "验证" : "测试"
}

export type ModelInput = Pick<ExperimentConfig, "platform" | "early_cycles" | "points_per_cycle">

/** Each mask exposes a prefix of the input. The task averages predictions per cell. */
export function predictionRange(config: ModelInput) {
  const limit = config.early_cycles
  const params = config.platform?.factory.params
  if (typeof params?.seq_len !== "number") return { min: limit, max: limit }
  const min = Math.max(params.seq_len, typeof params.eval_cycle_min === "number" ? params.eval_cycle_min : 1)
  const max = Math.min(limit, typeof params.eval_cycle_max === "number" ? params.eval_cycle_max : limit)
  return { min, max }
}

export function samePredictionRange(a: ModelInput, b: ModelInput) {
  const left = predictionRange(a)
  const right = predictionRange(b)
  return left.min === right.min && left.max === right.max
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
  /** Window supported by all skipped training cells, independent of validation and test labels. */
  skippedTrainingWindow?: number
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

/** Flower runs the configured task locally on each client, not as the experiment itself. */
export function experimentTask(item: Experiment) {
  return item.kind === "federated" ? experimentKinds.federated : (item.taskType ?? experimentKinds[item.kind])
}

export function missingInputs(item: Experiment) {
  return [
    item.removedInput && `来源「${item.removedInput}」已删除`,
    item.removedSplits.length > 0 && `${item.removedSplits.length} 份原划分仅保留快照`,
  ]
    .filter(Boolean)
    .join("，")
}

export interface Experiment extends Binding {
  componentPins: string
  kind: ExperimentKind
  /** Registered DeepPlatform task.type. Older flat configurations have no task component. */
  taskType: string | null
  /** Inputs removed after archiving. The original YAML and results remain intact. */
  removedInput: string | null
  removedSplits: string[]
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
  createdAt: number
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
    yaml: experimentYamlSchema,
    componentPins: { type: "string", maxLength: 32768 },
    revision,
  },
} as const
export type SaveExperiment = FromSchema<typeof experimentSchema>

/** Distinct cells across the proposed runs, counted by their assigned use. */
export interface ValidationSummary {
  modelLabel: string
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
