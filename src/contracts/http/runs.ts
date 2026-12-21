import type { Prediction } from "../compute/training"
import type { Gpu } from "./devices"
import type { Binding, ExperimentConfig, MetricSpec } from "./experiments"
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

export interface MetricScore extends MetricSpec {
  value: number
  percent: boolean
}

export type MetricAggregation = "mean_by_battery" | "per_window"

export interface Metrics {
  aggregation: MetricAggregation
  evaluated: number
  requested: MetricScore[]
  coverage: number | null
  meanWidth: number | null
}

/** Single-input latency on the full evaluation set, after warming up the model. */
export interface InferenceTiming {
  samples: number
  warmup: number
  medianMs: number
  p95Ms: number
}

export interface Run extends Binding {
  inference?: InferenceTiming
  splitName: string
  targetPool?: number
  trial: Trial | null
  clients: Participant[]
  id: string
  number: number
  experimentId: string
  experimentName: string
  name: string
  revision: number
  config: ExperimentConfig
  state: RunState
  /** 每轮指标到达时更新的进度。 */
  epoch: number
  bestEpoch: number | null
  validation: number | null
  validationMetrics?: MetricScore[]
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  metrics: Metrics | null
  message: string
  testKey: string
}

export type SeriesEntry = Pick<
  Run,
  | "id"
  | "number"
  | "trial"
  | "metrics"
  | "bestEpoch"
  | "epoch"
  | "validation"
  | "validationMetrics"
  | "state"
  | "message"
  | "testKey"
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

/** 实验目录里的一个文件，路径相对于运行目录。 */
export interface Artifact {
  name: string
  bytes: number
}

export interface RunReport extends Run {
  yaml: string
  /** 指标、预测和产物都从实验目录里读取。 */
  environment: RunEnvironment
  estimates: Estimate[]
  artifacts: Artifact[]
  /** 标签缩放，保存在实验目录的 checkpoint/scalers.json。 */
  mean: number | null
  scale: number | null
  sourceId: string
}

export interface RunDetail extends RunReport, LogSlice {
  /** 每轮指标，由实验配置里的 metric 组件决定有哪些键。 */
  history: EpochRecord[]
}

export interface HistoryFilter {
  federated?: boolean
  search?: string
  compatibleWith?: string
  compareTo?: string
  completed?: boolean
}

export interface Queue {
  runs: Run[]
  environment: EnvironmentStatus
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

/** deeplatform 的实验目录里各分组的指标：键由实验配置中的 metric 组件决定，没有样本时为 null。 */
export type MetricValues = Record<string, number | null>

/** metrics.jsonl 的一行：一轮训练结束时的训练、验证和测试指标。 */
export interface GroupMetrics {
  train: MetricValues
  validation: MetricValues
  test: MetricValues
}

export interface EpochRecord extends GroupMetrics {
  stage?: string
  epoch: number
  clients?: (GroupMetrics & { client: number })[]
}

/** best_result.json：最佳轮次的指标，以及按电池平均的测试预测。 */
export interface ExperimentResult {
  inference?: InferenceTiming
  stage?: string
  epoch?: number
  train?: MetricValues
  validation?: MetricValues
  test: MetricValues
  metric_aggregation?: MetricAggregation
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

/** 控制台轮询的一段输出：文件游标之外，还说明输出是否仍在增长。 */
export interface ConsoleChunk extends LogChunk {
  /** 输出还在增长：读到末尾后也应继续轮询。 */
  active: boolean
}
