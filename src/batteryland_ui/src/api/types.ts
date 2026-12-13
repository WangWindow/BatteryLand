import type { RoomSettings } from "./client/experiments"
import type { components } from "./schema"

export type Schema = components["schemas"]
export type Battery = Schema["Battery"]
export type DataSource = Schema["DataSource"]
export type Split = Schema["Split"]
export type SplitWrite = Schema["SplitWrite"]
export type SelectionRow = Schema["SplitSourceSelection"]
export type Component = Schema["Component"]
export type TrainingTask = Schema["TaskDescriptor"]
/**
 * A validated experiment row.  The generated schema still describes the
 * retired federated partition fields; the new backend contract carries the
 * server room settings in `federated` instead.  The contract is documented in
 * docs/architecture/federated-learning.md.
 */
export type Experiment = Omit<Schema["ValidatedExperiment"], "federated" | "federated_split_id"> & {
  federated?: RoomSettings | null
}
export type ExperimentSummary = Schema["ExperimentSummary"]
export type Artifact = Schema["Artifact"]
export type CheckpointBundle = Schema["CheckpointBundle"]
export type Result = Schema["Result"]
export type Metric = Schema["Metric"]
/** Chart view data assembled by the frontend; no backend route returns this shape. */
export type Chart = {
  id: string
  kind: "bar" | "line" | "scatter"
  title: string
  x_axis: { label: string; unit: string | null; value_type: "category" | "number" }
  y_axis: { label: string; unit: string | null; value_type: "category" | "number" }
  series: {
    id: string
    label: string
    points: {
      x: number | string
      y: number | null
      experiment_id?: string | null
      battery_id?: string | null
    }[]
  }[]
  warnings: string[]
}
export type Page<T> = { items: T[]; total: number; page: number; page_size: number }
/**
 * A server validation result.  The generated schema still describes the
 * retired federated partition preview; the new contract returns the validated
 * server room settings instead.  Documented in
 * docs/architecture/federated-learning.md.
 */
export type Validation = Omit<Schema["ValidationResult"], "federated" | "federated_split_id"> & {
  federated?: RoomSettings | null
}
export type NodeResources = Schema["SchedulerNode"]

/** Request context for cache/build calls; server defaults may be omitted. */
export type DomainShiftFeatureSource = Partial<Pick<Schema["CacheRequest"], "feature_space" | "model">>
/**
 * UI form shape for domain-shift requests. OpenAPI marks request fields that
 * have server defaults as required, while the form omits them.
 */
export type DomainShiftConfig = Partial<Schema["AnalysisRequest"]> &
  Pick<Schema["AnalysisRequest"], "source_ids" | "target_ids">
export type DomainShiftArchitecture = Schema["ModelArchitecture"]
export type DomainShiftModelOption = Schema["ModelOption"]
export type DomainShiftCacheStatus = Schema["DomainShiftCacheStatus"]
export type DomainShiftJob = Schema["DomainShiftJob"]
export type DomainShiftAnalysis = Schema["DomainShiftAnalysis"]
export type DomainShiftModelAnalysis = Schema["DomainShiftModelAnalysis"]
export type DomainShiftDistribution = Schema["DomainShiftDistribution"]
export type SohCurvesResult = Schema["SohCurvesResult"]

export type ClearJobsResult = Schema["ClearJobsResult"]
export type OperationLogEntry = Schema["OperationLogEntry"]
export type OperationCategory = Schema["OperationCategory"]
export type OperationLogMeta = Schema["OperationLogMeta"]

export type AnalysisIndexStatus = Schema["AnalysisIndexStatus"]

/** A scheduler job; its state is the backend's one job-state vocabulary. */
export type Job = Schema["SchedulerJob"]
