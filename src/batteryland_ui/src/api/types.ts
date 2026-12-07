import type { components } from "./schema"

export type Schema = components["schemas"]
export type Battery = Schema["Battery"]
export type DataSource = Schema["DataSource"]
export type Split = Schema["Split"]
export type SplitWrite = Schema["SplitWrite"]
export type FederatedSplit = Schema["FederatedSplit"]
export type FederatedSplitWrite = Schema["FederatedSplitWrite"]
export type FederatedSplitGenerate = Schema["FederatedSplitGenerate"]
export type FederatedSplitPreview = Schema["FederatedSplitPreview"]
export type FederatedPreviewClient = Schema["FederatedPreviewClient"]
export type SelectionRow = Schema["SplitSourceSelection"]
export type Component = Schema["Component"]
export type TrainingTask = Schema["TaskDescriptor"]
export type Experiment = Schema["ValidatedExperiment"]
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
export type NodeResources = {
  id: string
  last_seen_at: string
  resources: {
    cpu_percent?: number | null
    memory_total?: number | null
    memory_available?: number | null
    reason?: string | null
    gpus?: {
      cuda_index: number
      uuid: string
      total_bytes?: number | null
      free_bytes?: number | null
      memory_used_bytes?: number | null
      utilization_percent?: number | null
      reason?: string | null
      slots_total?: number | null
      slots_used?: number | null
    }[]
  }
}

export type DomainShiftFeatureSource = {
  feature_space?: "physical" | "model"
  model?:
    | { experiment_id: string; checkpoint_id: string; layer: "embedding" }
    | {
        model_type: string
        parameters: Record<string, unknown>
        initialization_seed: number
        layer: "embedding"
      }
    | null
}
export type DomainShiftArchitecture = {
  model_type: string
  parameters: Record<string, unknown>
  required_parameters: string[]
  supported: boolean
  reason: string | null
}
export type DomainShiftModelOption = {
  experiment_id: string
  name: string
  model_type: string
  checkpoints: {
    id: string
    name: string
    supported: boolean
    reason: string | null
    run_id: string | null
    relative_key: string
    relative_path: string
  }[]
}
export type DomainShiftConfig = DomainShiftFeatureSource & {
  source_ids: string[]
  target_ids: string[]
  stride: number
  max_cycles: number
  minimum_coverage: number
  level: "cycle" | "cell"
  feature_groups: string[]
  excluded_features: string[]
  seed: number
  points_per_dataset: number
  pca_fit: "all" | "source"
  projection_method?: "tsne" | "pca"
  pool_dim?: number
  pca_dim?: number
  tsne_perplexity?: number
  tsne_iterations?: number
}
export type DomainShiftCacheStatus = {
  items: {
    source_id: string
    name: string
    cached_files: number
    total_files: number
    missing_files: number
  }[]
  missing_files: number
}
export type DomainShiftJob = {
  id: string
  state: "queued" | "running" | "completed" | "completed_with_errors" | "failed"
  done: number
  total: number
  current_file?: string | null
  built: number
  failed: [string, string, string][]
  error?: string | null
}
export type DomainShiftAnalysis = {
  model_analysis?: DomainShiftModelAnalysis
  representation?: {
    feature_space: "physical" | "model"
    model: DomainShiftFeatureSource["model"]
    model_type?: string
    checkpoint_name?: string
    weight_sha256?: string | null
    weight_source?: "random" | "checkpoint"
    initialization_seed?: number | null
  }
  summary: {
    source_count: number
    target_count: number
    feature_count: number
    sample_count: number
    sample_unit: string
  }
  datasets: {
    source_id: string
    name: string
    domain: string
    cells: number
    samples: number
    extracted_cycles: number
    nominal_capacity_range: string
    temperature_coverage?: number | null
  }[]
  features: { name: string; group: string }[]
  dropped_features: { feature: string; reason: string }[]
  pca: {
    points: {
      dataset: string
      dataset_name: string
      domain: string
      cell_uid: string
      pc1: number
      pc2: number
    }[]
    explained_variance: number[]
    loadings: Record<string, { feature: string; loading: number }[]>
  }
  shift: {
    feature: string
    group: string
    source_mean: number
    target_mean: number
    source_std: number
    target_std: number
    wd_norm: number
    smd: number
    n_source: number
    n_target: number
  }[]
  pairwise: {
    source_id: string
    source_name: string
    target_id: string
    target_name: string
    mean_distance: number
  }[]
}
export type DomainShiftModelAnalysis = {
  method: "tsne" | "pca"
  input_dimensions: number
  pooled_dimensions: number
  pca_dimensions: number
  perplexity: number | null
  explained_variance: number[]
  reference_threshold: number | null
  warnings: string[]
  points: {
    dataset: string
    dataset_name: string
    domain: string
    cell_uid: string
    x: number
    y: number
    cycle_number?: number | null
  }[]
  similarities: {
    target_id: string
    target_name: string
    samples: number
    centroid_cosine_distance: number | null
    mean_nearest_source_distance: number | null
    outside_source_fraction: number | null
  }[]
  matches: {
    target_id: string
    target_name: string
    cell_uid: string
    nearest_source_id: string
    nearest_source_name: string
    nearest_source_cell_uid: string
    cosine_distance: number | null
    outside_source: boolean | null
  }[]
}
export type DomainShiftDistribution = {
  feature: string
  series: { key: string; label: string; points: { x: number; y: number }[] }[]
  trend_series: { key: string; label: string; points: { x: number; y: number }[] }[]
  box_statistics: {
    key: string
    label: string
    min: number
    q1: number
    median: number
    q3: number
    max: number
  }[]
  statistics: {
    source_id: string
    name: string
    count: number
    mean: number
    std: number
    min: number
    q1: number
    median: number
    q3: number
    max: number
  }[]
}

export type SohCurvesResult = {
  source_name: string
  items: {
    battery_id: string
    file_name: string
    cell_id: string
    points: { cycle: number; soh: number }[]
  }[]
  warnings: string[]
}

export type ClearJobsResult = Schema["ClearJobsResult"]
export type OperationLogEntry = Schema["OperationLogEntry"]
export type OperationCategory = Schema["OperationCategory"]
export type OperationLogMeta = Schema["OperationLogMeta"]

export type AnalysisIndexStatus = Schema["AnalysisIndexStatus"]
export type AnalysisRun = Schema["AnalysisRun"]
export type AnalysisRunDetail = Schema["AnalysisRunDetail"]
export type AnalysisRunMeta = Schema["AnalysisRunMeta"]
export type AnalysisRunArchive = Schema["AnalysisRunArchive"]

/** States a scheduler job can report; train jobs reuse the experiment states. */
export type JobState =
  | "queued"
  | "starting"
  | "running"
  | "stopping"
  | "pausing"
  | "paused"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "stopped"
  | "needs_reconciliation"

/** A scheduler job. The API reports the state as a plain string; it is narrowed here. */
export type Job = Omit<Schema["SchedulerJob"], "state"> & { state: JobState }
