import type { QueryClient, QueryKey } from "@tanstack/react-query"

/**
 * Every React Query key in the UI. Keys are kept as factories so cache and
 * invalidation prefixes stay identical to the arrays they replaced.
 */
export const qk = {
  // Analysis runs and operation logs.
  analysisRunMeta: () => ["analysis-run-meta"] as const,
  analysisRuns: (search: string, kind: string, state: string, page: number) =>
    ["analysis-runs", search, kind, state, page] as const,
  analysisRunsPrefix: () => ["analysis-runs"] as const,
  analysisRun: (id: string | null | undefined) => ["analysis-run", id] as const,
  operationLogMeta: () => ["operation-log-meta"] as const,
  operationLogs: (search: string, category: string, page: number) =>
    ["operation-logs", search, category, page] as const,

  // Experiments.
  experiments: (federated: boolean, search: string, state: string, page: number) =>
    ["experiments", federated, search, state, page] as const,
  experimentsPrefix: () => ["experiments"] as const,
  experimentsSucceeded: (task: string) => ["experiments", task, "succeeded"] as const,
  experimentSources: () => ["experiments", "checkpoint-sources"] as const,
  experiment: (id: string | null | undefined) => ["experiment", id] as const,
  experimentTemplate: (id: string | null | undefined) => ["experiment-template", id] as const,
  experimentStatus: (id: string | null | undefined) => ["experiment-status", id] as const,
  experimentMetrics: (id: string | null | undefined) => ["experiment-metrics", id] as const,
  result: (id: string | null | undefined) => ["result", id] as const,
  artifacts: (id: string | null | undefined) => ["artifacts", id] as const,
  artifactPreview: (id: string | null | undefined) => ["artifact-preview", id] as const,
  logs: (id: string, stream: "train" | "console", cursor: string | undefined) =>
    ["logs", id, stream, cursor] as const,
  logsPrefix: (id: string) => ["logs", id] as const,

  // Splits, sources, the battery catalogue and logical datasets.
  splitList: (page: number, search: string) => ["splits", page, search] as const,
  splitsPrefix: () => ["splits"] as const,
  splitSelect: () => ["splits", "select"] as const,
  split: (id: string | null | undefined) => ["split", id] as const,
  splitMembers: (id: string, partition: string, page: number, search: string) =>
    ["split-members", id, partition, page, search] as const,
  splitsSummary: () => ["splits-summary"] as const,
  splitMergeSources: () => ["splits-merge-sources"] as const,
  splitMergePreview: (key: string) => ["splits-merge-preview", key] as const,
  sources: () => ["sources"] as const,
  datasetRoots: () => ["dataset-roots"] as const,
  batteries: (sourceId: string | null, search: string, page: number) =>
    ["batteries", sourceId, search, page] as const,
  batteriesPrefix: () => ["batteries"] as const,
  catalogStatus: () => ["catalog-status"] as const,
  logicalDatasets: () => ["logical-datasets"] as const,
  logicalDataset: (id: string | null | undefined) => ["logical-dataset", id] as const,
  logicalDatasetMembers: (id: string, page: number) => ["logical-dataset-members", id, page] as const,
  battery: (id: string) => ["battery", id] as const,
  selectionPreview: (selectionKey: string, page: number) =>
    ["selection-preview", selectionKey, page] as const,

  // Battery detail.
  batteryPicker: (sourceId: string, search: string) =>
    ["battery-detail", "picker", sourceId, search] as const,
  batteryCyclesWindow: (id: string | null, start: number | undefined, end: number | undefined) =>
    ["battery-detail", "cycles-window", id, start, end] as const,
  batteryIncremental: (id: string | null, index: number | null) =>
    ["battery-detail", "incremental", id, index] as const,
  batteryAnalysis: (id: string | null) => ["battery-detail", "analysis", id] as const,
  batteryCycles: (id: string | null) => ["battery-detail", "cycles", id] as const,
  batterySample: (id: string | null, index: number | null) =>
    ["battery-detail", "sample", id, index] as const,
  batteryDetail: (id: string | null) => ["battery-detail", "battery", id] as const,

  // Data overview.
  dataOverviewPrefix: () => ["data-overview"] as const,
  dataOverviewClassifications: () => ["data-overview", "classifications"] as const,
  dataOverviewTrajectories: (ids: string[]) => ["data-overview", "trajectories", ids] as const,
  dataOverviewTrajectoriesPrefix: () => ["data-overview", "trajectories"] as const,
  dataOverviewQuality: () => ["data-overview", "quality"] as const,
  dataOverviewIntegrity: () => ["data-overview", "integrity"] as const,
  batteryAnalysisIndex: () => ["battery-analysis-index"] as const,

  // Scheduler.
  schedulerJobs: () => ["scheduler-jobs"] as const,
  schedulerStatus: () => ["scheduler-status"] as const,
  resources: () => ["resources"] as const,

  // Trends.
  trendsClassifications: () => ["trends", "classifications"] as const,

  // Domain shift.
  domainShiftModels: () => ["domain-shift-models"] as const,
  domainShiftCache: (selected: string[], stride: number, context: unknown) =>
    ["domain-shift-cache", selected, stride, context] as const,
  domainShiftCachePrefix: () => ["domain-shift-cache"] as const,
  domainShiftJob: (jobId: string) => ["domain-shift-job", jobId] as const,
  domainShiftDistribution: (config: unknown, feature: string, groupBy: string, bins: number, clip: boolean) =>
    ["domain-shift-distribution", config, feature, groupBy, bins, clip] as const,

  // Weights and components.
  checkpoints: (componentId: string, sourceExperimentId: string, search: string, page: number) =>
    ["checkpoints", componentId, sourceExperimentId, search, page] as const,
  checkpointsPrefix: () => ["checkpoints"] as const,
  checkpointPicker: () => ["checkpoints", "picker"] as const,
  checkpoint: (id: string | null | undefined) => ["checkpoint", id] as const,
  components: () => ["components"] as const,
  componentSchema: (scope: string, type: string) => ["component-schema", scope, type] as const,
  componentSource: (scope: string, type: string) => ["component-source", scope, type] as const,

  // Federated partitions (preview during editing; stored rows for the detail page).
  federatedPreview: (key: string) => ["federated-preview", key] as const,
  federatedSplit: (id: string | null | undefined) => ["federated-split", id] as const,
  federatedSplitMembers: (id: string, selected: string | null, page: number, search: string) =>
    ["federated-split-members", id, selected, page, search] as const,

  // Experiment editor and model analysis.
  trainingTasks: () => ["training", "tasks"] as const,
  trainingConfigSchema: () => ["training", "config-schema"] as const,
  editorCheckpoints: () => ["checkpoints", "editor"] as const,
  singleModelSohCurves: (experimentId: string, dataset: string, curveFiles: string[]) =>
    ["single-model-soh-curves", experimentId, dataset, curveFiles] as const,
  multiModelSohCurves: (dataset: string | undefined, curveFiles: string[]) =>
    ["multi-model-soh-curves", dataset, curveFiles] as const,
}

/** Every cached query that is scoped to one experiment, for deletion cleanup. */
export function experimentScopedKeys(id: string): QueryKey[] {
  return [qk.experiment(id), qk.result(id), qk.artifacts(id), qk.logsPrefix(id)]
}

/** Invalidate one or more key prefixes, matching the old literal-array calls. */
export async function invalidateQueries(client: QueryClient, ...keys: QueryKey[]): Promise<void> {
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })))
}

/** Remove every entry under the given key prefixes. */
export function removeQueries(client: QueryClient, ...keys: QueryKey[]): void {
  for (const queryKey of keys) client.removeQueries({ queryKey })
}
