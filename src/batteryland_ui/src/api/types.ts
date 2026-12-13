import type { components } from "./schema"

export type Schema = components["schemas"]
export type Battery = Schema["Battery"]
export type DataSource = Schema["DataSource"]
export type Split = Schema["Split"]
export type SplitWrite = Schema["SplitWrite"]
export type SelectionRow = Schema["SplitSourceSelection"]
export type Component = Schema["Component"]
export type TrainingTask = Schema["TaskDescriptor"]
export type Experiment = Schema["ValidatedExperiment"]
/** The server room settings a federated experiment declares; the server executes them. */
export type RoomSettings = Schema["FederatedRoomSettings"]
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
export type Validation = Schema["ValidationResult"]
/** `GET /validated-experiments/{id}/federated-clients`: the room and the clients that joined. */
export type FederatedRoom = Schema["FederatedRoom"]
export type FederatedRoomState = Schema["FederatedRoomState"]
export type FederatedClient = Schema["FederatedClient"]
export type JoinFederatedClient = Schema["FederatedClientJoin"]
/** `GET /federated/server`: the platform-managed server process and its rooms. */
export type FederatedServerStatus = Schema["FederatedServerStatus"]
export type FederatedRoomSummary = Schema["FederatedRoomSummary"]
export type FederatedServerStrategy = Schema["FederatedServerStrategy"]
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
