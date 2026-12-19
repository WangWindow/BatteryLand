import type { ClientRound, Prediction } from "../compute/training"
import type { Gpu } from "./devices"
import type { Binding, ExperimentConfig } from "./experiments"
import { isEvaluation } from "./experiments"
import type { Participant } from "./federation"
import type { EnvironmentStatus } from "./signals"
import type { Trial } from "./transfer"

export const activeStates = ["queued", "preparing", "training", "evaluating", "stopping"] as const
export type RunState = (typeof activeStates)[number] | "succeeded" | "failed" | "cancelled" | "interrupted"

export function active(state: RunState) {
  return activeStates.some((key) => key === state)
}

export interface Estimate extends Prediction {
  client?: number
  sourceId?: string
  window?: { first: number | null; last: number | null }
  name: string
  group: string
  digest: string
  actual: number | null
}

export interface Metrics {
  evaluated?: number
  requested?: { name: string; value: number; percent: boolean }[]
  mae: number
  rmse: number
  mape: number
  coverage: number | null
  meanWidth: number | null
}

export interface Run extends Binding {
  targetPool?: number
  trial: Trial | null
  clients: Participant[]
  id: string
  number: number
  experimentId: string
  name: string
  revision: number
  config: ExperimentConfig
  state: RunState
  prepared: number
  reused: number
  epoch: number
  bestEpoch: number | null
  validation: number | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  metrics: Metrics | null
  message: string
  testKey: string
}

export type SeriesEntry = Pick<
  Run,
  "id" | "number" | "trial" | "metrics" | "bestEpoch" | "epoch" | "validation" | "state" | "message" | "testKey"
>

export function onlyPredicts(run: Run) {
  return isEvaluation(run.config) || run.trial?.method === "direct"
}

export interface LogSlice {
  events: RunEvent[]
  older: number | null
}

export interface RunEvent {
  sequence: number
  at: number
  state: RunState
  message: string
}

export interface RunEnvironment {
  pythonEnvironment?: string
  versions: EnvironmentStatus["versions"]
  application: string
  buildId?: string
  features: string
  model: string
  threads: number
  gpu?: Gpu | null
  /** 实验由 deeplatform 在运行目录里执行。 */
  engine?: "deeplatform"
}

/** 接入平台之前的运行写出的文件。 */
const legacyArtifacts = ["config.yaml", "context.json", "best.npz", "last.npz", "report.json"] as const
/** deeplatform 在实验目录里写出的文件。 */
export const platformArtifacts = [
  "config.yaml",
  "status.json",
  "train.log",
  "metrics.jsonl",
  "best_result.json",
  "checkpoint/model.safetensors",
  "checkpoint/label_scaler",
  "checkpoint/life_class_scaler",
  "checkpoint/scalers.json",
] as const
export const artifactNames = [...legacyArtifacts, ...platformArtifacts.slice(1)] as const
export function expectedArtifacts(run: Run) {
  return legacyArtifacts.filter(
    (name) => !name.endsWith(".npz") || (!onlyPredicts(run) && (name === "last.npz" || run.counts.validation > 0)),
  )
}

export type ArtifactName = (typeof artifactNames)[number]
export interface Artifact {
  name: ArtifactName
  digest: string
  bytes: number
}

export interface RunReport extends Run {
  yaml: string
  environment: RunEnvironment
  clientMetrics: { client: number; metrics: Metrics }[]
  estimates: Estimate[]
  artifacts: Artifact[]
  parameters: number | null
  mean: number | null
  scale: number | null
  sourceId: string
}

export interface RunDetail extends RunReport, LogSlice {
  /** 每轮指标，由实验配置里的 metric 组件决定有哪些键。 */
  history: EpochRecord[]
  clientRounds: ClientRound[]
}

export interface HistoryFilter {
  federated?: boolean
  search?: string
  compatibleWith?: string
  completed?: boolean
}

export interface Queue {
  runs: Run[]
  environment: EnvironmentStatus
  inferenceEnvironment: EnvironmentStatus
  total: number
}

export interface Running {
  id: string
  number: number
  state: RunState
  epoch: number
  epochs: number
  count: number
}

export interface RunCheck {
  state: "checking" | "verified" | "failed"
  checked: number
  total: number
  message: string
  notes: string[]
  at: number
}

/** deeplatform 的实验目录里各分组的指标：键由实验配置中的 metric 组件决定，没有样本时为 null。 */
export type MetricValues = Record<string, number | null>

/** metrics.jsonl 的一行：一轮训练结束时的训练、验证和测试指标。 */
export interface EpochRecord {
  stage?: string
  epoch: number
  train: MetricValues
  validation: MetricValues
  test: MetricValues
}

/** best_result.json：最佳轮次的指标，以及按电池平均的测试预测。 */
export interface ExperimentResult {
  stage?: string
  epoch?: number
  train?: MetricValues
  validation?: MetricValues
  test: MetricValues
  test_predictions_aggregation: "mean_by_battery"
  test_predictions: { file_name: string; prediction: number; target: number | null }[]
}

/** status.json：平台在实验开始和结束时写出。 */
export interface ExperimentStatus {
  pid: number
  device: string | null
  seed: number
  status: "running" | "completed" | "failed" | "interrupted"
  started_at: string
  finished_at?: string
  error?: string
}

/** 日志从字节游标处续读；游标总是停在完整的字符之后。 */
export interface LogChunk {
  text: string
  cursor: number
  size: number
}
