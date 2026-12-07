import type {
  AnalysisIndexStatus,
  AnalysisRun,
  AnalysisRunArchive,
  AnalysisRunDetail,
  AnalysisRunMeta,
  Artifact,
  Battery,
  CheckpointBundle,
  Component,
  DataSource,
  DomainShiftAnalysis,
  DomainShiftArchitecture,
  DomainShiftCacheStatus,
  DomainShiftConfig,
  DomainShiftDistribution,
  DomainShiftFeatureSource,
  DomainShiftJob,
  DomainShiftModelOption,
  Experiment,
  ExperimentSummary,
  FederatedSplit,
  FederatedSplitGenerate,
  FederatedSplitPreview,
  FederatedSplitWrite,
  Job,
  NodeResources,
  OperationLogEntry,
  OperationLogMeta,
  Page,
  Result,
  Schema,
  SohCurvesResult,
  Split,
  SplitWrite,
  Validation,
} from "./types"

const root = "/api/v1"

/** A field-level request error, addressed by the dotted request path (e.g. "body.client_count"). */
export type ApiFieldError = { path: string; message: string }

/** A failed API response, retaining the status and validation fields for retry and form decisions. */
export class ApiError extends Error {
  readonly status: number
  readonly fields: ApiFieldError[]

  constructor(status: number, message: string, fields: ApiFieldError[] = []) {
    super(message)
    this.status = status
    this.fields = fields
    this.name = "ApiError"
  }
}

export function retryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount > 0) return false
  if (!(error instanceof ApiError)) return error instanceof TypeError
  return error.status === 408 || error.status === 429 || error.status >= 500
}

export function qs(params: Record<string, unknown>): string {
  const search = new URLSearchParams()
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined || raw === null || raw === "") continue
    for (const value of Array.isArray(raw) ? raw : [raw]) search.append(key, String(value))
  }
  return search.size ? `?${search}` : ""
}

/** Per-battery cycle budget for chart series; windows refetch the same budget. */
export const CYCLE_CHART_MAX_POINTS = 4000
/** Per-series budget for multi-battery trajectory requests. */
export const TRAJECTORY_SERIES_MAX_POINTS = 400

async function responseError(response: Response, prefix = "请求失败"): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as {
    message?: unknown
    detail?: unknown
    data?: { fields?: unknown }
  } | null
  const message =
    typeof body?.message === "string"
      ? body.message
      : typeof body?.detail === "string"
        ? body.detail
        : `${prefix}（${response.status}）`
  const rawFields: unknown[] = Array.isArray(body?.data?.fields) ? body.data.fields : []
  const fields = rawFields.flatMap((field) => {
    const data = field as { path?: unknown; message?: unknown } | null
    return typeof data?.path === "string" && typeof data.message === "string"
      ? [{ path: data.path, message: data.message }]
      : []
  })
  const details = fields.map((field) => `${field.path} ${field.message}`)
  return new ApiError(response.status, details.length ? `${message}：${details.join("；")}` : message, fields)
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${root}${path}`, init)
  if (!response.ok) throw await responseError(response)
  const body = (await response.json()) as { data: T }
  return body.data
}
export type CyclePage = Schema["CyclePage"]

export type PendingAnalysis = { status: "queued" | "running"; battery_id: string }

/** An on-demand analysis response: 202 responses report work still in progress. */
export type AnalysisResponse<T> =
  | { kind: "ready"; data: T }
  | { kind: "pending"; status: PendingAnalysis["status"] }

export type CycleSamplePoint = [
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
]

export type CycleSample = {
  index: number
  number: number | string
  point_count: number
  sample_indices: number[]
  duration_min: number | null
  time_unit: "min" | "sample"
  points: CycleSamplePoint[]
  features: Record<string, number | null>
}

export type IncrementalCurve = {
  status: "ready" | "unavailable"
  reason: string | null
  sample_count: number
  voltage_span_V: number | null
  voltage_range_V: [number, number] | null
  derivative_bins: number
  points: [number, number][]
}

export type IncrementalCapacity = {
  index: number
  number: number | string
  method: {
    voltage_bin_V: number
    smoothing_bins: number
    minimum_samples: number
    minimum_derivative_bins: number
    current_tolerance_fraction: number
    discharge_sign: string
  }
  charge: IncrementalCurve
  discharge: IncrementalCurve
}

async function requestMaybePending<T>(path: string, signal?: AbortSignal): Promise<AnalysisResponse<T>> {
  const response = await fetch(`${root}${path}`, { signal })
  if (response.status === 202) {
    const body = (await response.json()) as { data: PendingAnalysis }
    return { kind: "pending", status: body.data.status }
  }
  if (!response.ok) throw await responseError(response)
  const body = (await response.json()) as { data: T }
  return { kind: "ready", data: body.data }
}

const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal })
const getText = async (path: string, signal?: AbortSignal): Promise<string> => {
  const response = await fetch(`${root}${path}`, { signal })
  if (!response.ok) throw await responseError(response)
  return response.text()
}
const send = <T>(path: string, body?: unknown, method = "POST", signal?: AbortSignal) =>
  request<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
const file = <T>(path: string, form: FormData, method = "POST") => request<T>(path, { method, body: form })

export const api = {
  sources: (signal?: AbortSignal) => get<Page<DataSource>>("/data-sources?page_size=200", signal),
  datasetRoots: (signal?: AbortSignal) => get<Schema["DatasetRootInfo"][]>("/dataset-roots", signal),
  batteries: (
    params: {
      source_ids?: string[]
      q?: string
      availability?: string
      page?: number
      page_size?: number
    } = {},
    signal?: AbortSignal,
  ) => get<Page<Battery>>(`/batteries${qs({ page_size: 120, ...params })}`, signal),
  battery: (id: string, signal?: AbortSignal) => get<Battery>(`/batteries/${encodeURIComponent(id)}`, signal),
  splits: (
    params: {
      page?: number
      page_size?: number
      q?: string
      source_ids?: string[]
      logical_dataset_id?: string
    } = {},
    signal?: AbortSignal,
  ) => get<Page<Split>>(`/splits${qs({ page_size: 50, ...params })}`, signal),
  split: (id: string, signal?: AbortSignal) => get<Split>(`/splits/${encodeURIComponent(id)}`, signal),
  previewSplit: (body: SplitWrite) => send<Schema["SplitPreviewResponse"]>("/splits/preview", body),
  createSplit: (body: SplitWrite) => send<Split>("/splits", body),
  updateSplit: (id: string, body: Schema["SplitUpdate"]) =>
    send<Split>(`/splits/${encodeURIComponent(id)}`, body, "PUT"),
  deleteSplit: (id: string) =>
    request<{ deleted: boolean }>(`/splits/${encodeURIComponent(id)}`, { method: "DELETE" }),
  splitMembers: (id: string, partition?: string, page = 1, q?: string, signal?: AbortSignal) =>
    get<Page<Battery>>(
      `/splits/${encodeURIComponent(id)}/members${qs({ partition, q, page, page_size: 100 })}`,
      signal,
    ),
  previewSplitImport: (data: File, bindings: Record<string, string> = {}) => {
    const form = new FormData()
    form.set("file", data)
    form.set("member_bindings", JSON.stringify(bindings))
    return file<Schema["SplitImportPreview"]>("/splits/import/preview", form)
  },
  importSplit: (data: File, bindings: Record<string, string> = {}) => {
    const form = new FormData()
    form.set("file", data)
    form.set("member_bindings", JSON.stringify(bindings))
    return file<Split>("/splits/import", form)
  },
  federatedSplits: (params: { page?: number; page_size?: number; q?: string } = {}, signal?: AbortSignal) =>
    get<Page<FederatedSplit>>(`/federated-splits${qs({ page_size: 30, ...params })}`, signal),
  federatedSplit: (id: string, signal?: AbortSignal) =>
    get<FederatedSplit>(`/federated-splits/${encodeURIComponent(id)}`, signal),
  previewFederatedSplit: (body: FederatedSplitGenerate) =>
    send<FederatedSplitPreview>("/federated-splits/preview", body),
  createFederatedSplit: (body: FederatedSplitWrite) => send<FederatedSplit>("/federated-splits", body),
  deleteFederatedSplit: (id: string) =>
    request<{ deleted: boolean }>(`/federated-splits/${encodeURIComponent(id)}`, { method: "DELETE" }),
  federatedSplitMembers: (id: string, client: string, page = 1, q?: string, signal?: AbortSignal) =>
    get<Page<Battery>>(
      `/federated-splits/${encodeURIComponent(id)}/members${qs({ client, q, page, page_size: 100 })}`,
      signal,
    ),
  components: (signal?: AbortSignal) => get<Component[]>("/components", signal),
  tasks: (signal?: AbortSignal) => get<Schema["TaskDescriptor"][]>("/training/tasks", signal),
  componentSchema: (scope: string, type: string, signal?: AbortSignal) =>
    get<Record<string, unknown>>(
      `/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}/schema`,
      signal,
    ),
  componentSource: (scope: string, type: string, signal?: AbortSignal) =>
    get<Schema["ComponentSource"]>(
      `/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}/source`,
      signal,
    ),
  setComponentState: (scope: string, type: string, state: "enabled" | "disabled") =>
    send<Component>(
      `/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}`,
      { state },
      "PATCH",
    ),
  deleteComponent: (scope: string, type: string) =>
    request<Component>(`/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}`, {
      method: "DELETE",
    }),
  restoreComponent: (scope: string, type: string) =>
    send<Component>(`/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}/restore`),
  updateComponent: (scope: string, type: string, data: File) => {
    const form = new FormData()
    form.set("file", data)
    return file<Component>(
      `/components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}`,
      form,
      "PUT",
    )
  },
  uploadComponent: (scope: string, data: File) => {
    const form = new FormData()
    form.set("scope", scope)
    form.set("file", data)
    return file<Schema["ComponentUpload"]>("/components/uploads", form)
  },
  checkpoints: (
    params: {
      component_id?: string
      source_experiment_id?: string
      q?: string
      page?: number
      page_size?: number
    } = {},
    signal?: AbortSignal,
  ) => get<Page<CheckpointBundle>>(`/checkpoints${qs({ page_size: 50, ...params })}`, signal),
  checkpoint: (id: string, signal?: AbortSignal) =>
    get<CheckpointBundle>(`/checkpoints/${encodeURIComponent(id)}`, signal),
  uploadCheckpoint: (input: {
    componentId: string
    file: File
    name?: string
    description?: string
    labelScaler?: File | null
    lifeClassScaler?: File | null
    sourceExperimentId?: string
  }) => {
    const form = new FormData()
    form.set("component_id", input.componentId)
    form.set("file", input.file)
    if (input.name?.trim()) form.set("name", input.name.trim())
    if (input.description?.trim()) form.set("description", input.description.trim())
    if (input.labelScaler) form.set("label_scaler", input.labelScaler)
    if (input.lifeClassScaler) form.set("life_class_scaler", input.lifeClassScaler)
    if (input.sourceExperimentId) form.set("source_experiment_id", input.sourceExperimentId)
    return file<CheckpointBundle>("/checkpoints", form)
  },
  updateCheckpoint: (id: string, body: Schema["CheckpointUpdate"]) =>
    send<CheckpointBundle>(`/checkpoints/${encodeURIComponent(id)}`, body, "PATCH"),
  deleteCheckpoint: (id: string) =>
    request<{ deleted: boolean }>(`/checkpoints/${encodeURIComponent(id)}`, { method: "DELETE" }),
  experiments: (
    params: { page?: number; page_size?: number; q?: string; state?: string } = {},
    signal?: AbortSignal,
  ) => get<Page<ExperimentSummary>>(`/validated-experiments${qs({ page_size: 50, ...params })}`, signal),
  experiment: (id: string, signal?: AbortSignal) =>
    get<Experiment>(`/validated-experiments/${encodeURIComponent(id)}`, signal),
  experimentStatus: (id: string, signal?: AbortSignal) =>
    get<Schema["ExperimentStatus"]>(`/validated-experiments/${encodeURIComponent(id)}/status`, signal),
  validateFederated: (config_text: string, federated_split_id: string, checkpoint_id?: string | null) =>
    send<Validation>("/training/validation", {
      config_text,
      federated_split_id,
      checkpoint_id: checkpoint_id || null,
    }),
  validate: (config_text: string, split_id: string, split_version: number, checkpoint_id?: string | null) =>
    send<Validation>("/training/validation", {
      config_text,
      split_id,
      split_version,
      checkpoint_id: checkpoint_id || null,
    }),
  saveExperiment: (body: Schema["ValidatedExperimentWrite"]) =>
    send<Experiment>("/validated-experiments", body),
  updateExperiment: (id: string, body: Schema["ValidatedExperimentUpdate"]) =>
    send<Experiment>(`/validated-experiments/${encodeURIComponent(id)}`, body, "PUT"),
  deleteExperiment: (id: string) =>
    request<{ deleted: boolean }>(`/validated-experiments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  submit: (id: string) => send<Experiment>(`/validated-experiments/${encodeURIComponent(id)}/submit`),
  stop: (id: string) => send<Experiment>(`/validated-experiments/${encodeURIComponent(id)}/stop`),
  results: (id: string, signal?: AbortSignal) =>
    get<Result>(`/experiments/${encodeURIComponent(id)}/results`, signal),
  artifacts: (id: string, signal?: AbortSignal) =>
    get<Artifact[]>(`/experiments/${encodeURIComponent(id)}/artifacts`, signal),
  artifactText: (id: string, signal?: AbortSignal) =>
    getText(`/artifacts/${encodeURIComponent(id)}/preview/text`, signal),
  logs: (id: string, stream = "console", cursor?: string, signal?: AbortSignal) =>
    get<Schema["LogChunk"]>(
      `/experiments/${encodeURIComponent(id)}/logs${qs({ stream, cursor, limit_bytes: 65536 })}`,
      signal,
    ),
  queue: (signal?: AbortSignal) => get<Schema["Queue"]>("/scheduler/queue", signal),
  schedulerJobs: (signal?: AbortSignal) => get<Job[]>("/scheduler/jobs", signal),
  clearJobs: (category: Schema["ClearJobsRequest"]["category"]) =>
    send<Schema["ClearJobsResult"]>("/scheduler/jobs/clear", { category }),
  operationLogs: (
    params: { q?: string; category?: string; page?: number; page_size?: number } = {},
    signal?: AbortSignal,
  ) => get<Page<OperationLogEntry>>(`/operation-logs${qs({ page_size: 50, ...params })}`, signal),
  operationLogMeta: (signal?: AbortSignal) => get<OperationLogMeta>("/operation-logs/meta", signal),
  resources: (signal?: AbortSignal) => get<NodeResources[]>("/scheduler/resources", signal),
  scheduler: (signal?: AbortSignal) => get<Schema["SchedulerStatus"]>("/scheduler/status", signal),
  compare: (body: Schema["ComparisonRequest"]) => send<Schema["ComparisonData"]>("/comparisons", body),
  differences: (body: Schema["DifferenceRequest"]) => send<Schema["DifferenceResult"]>("/differences", body),
  charts: (body: Schema["ChartRequest"]) => send<Schema["ChartBundle"]>("/charts", body),
  catalogStatus: (signal?: AbortSignal) => get<Schema["CatalogStatus"]>("/catalog/status", signal),
  selectionPreview: (body: Schema["PreviewWrite"], page = 1, signal?: AbortSignal) =>
    request<Page<Battery>>(`/selections/preview${qs({ page, page_size: 40 })}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
  logicalDatasets: (page = 1, signal?: AbortSignal) =>
    get<Page<Schema["LogicalDataset"]>>(`/logical-datasets${qs({ page, page_size: 50 })}`, signal),
  logicalDataset: (id: string, signal?: AbortSignal) =>
    get<Schema["LogicalDataset"]>(`/logical-datasets/${encodeURIComponent(id)}`, signal),
  logicalDatasetMembers: (id: string, page = 1, signal?: AbortSignal) =>
    get<Page<Schema["LogicalDatasetMember"]>>(
      `/logical-datasets/${encodeURIComponent(id)}/members${qs({ page, page_size: 50 })}`,
      signal,
    ),
  createLogicalDataset: (body: Schema["LogicalDatasetWrite"]) =>
    send<Schema["LogicalDataset"]>("/logical-datasets", body),
  deleteLogicalDataset: (id: string) =>
    request<{ deleted: boolean }>(`/logical-datasets/${encodeURIComponent(id)}`, { method: "DELETE" }),
  domainShiftModels: (signal?: AbortSignal) => get<DomainShiftModelOption[]>("/domain-shift/models", signal),
  domainShiftArchitectures: (signal?: AbortSignal) =>
    get<DomainShiftArchitecture[]>("/domain-shift/architectures", signal),
  domainShiftCacheStatus: (source_ids: string[], stride: number, context: DomainShiftFeatureSource = {}) =>
    send<DomainShiftCacheStatus>("/domain-shift/cache/status", { source_ids, stride, ...context }),
  startDomainShiftBuild: (
    source_ids: string[],
    stride: number,
    workers: number,
    options: DomainShiftFeatureSource & { batch_size?: number; device?: string } = {},
  ) => send<DomainShiftJob>("/domain-shift/jobs", { source_ids, stride, workers, ...options }),
  domainShiftJob: (id: string, signal?: AbortSignal) =>
    get<DomainShiftJob>(`/domain-shift/jobs/${encodeURIComponent(id)}`, signal),
  domainShiftAnalysis: (body: DomainShiftConfig) => send<DomainShiftAnalysis>("/domain-shift/analysis", body),
  domainShiftDistribution: (
    body: DomainShiftConfig & {
      feature: string
      group_by: "dataset" | "domain"
      bins: number
      clip: boolean
    },
  ) => send<DomainShiftDistribution>("/domain-shift/distribution", body),
  analysisRuns: (
    params: { q?: string; kind?: string; state?: string; page?: number; page_size?: number } = {},
    signal?: AbortSignal,
  ) => get<Page<AnalysisRun>>(`/analysis-runs${qs({ page_size: 50, ...params })}`, signal),
  analysisRunMeta: (signal?: AbortSignal) => get<AnalysisRunMeta>("/analysis-runs/meta", signal),
  analysisRun: (id: string, signal?: AbortSignal) =>
    get<AnalysisRunDetail>(`/analysis-runs/${encodeURIComponent(id)}`, signal),
  rerunAnalysisRun: (id: string) => send<AnalysisRunDetail>(`/analysis-runs/${encodeURIComponent(id)}/rerun`),
  archiveAnalysisRun: (id: string) =>
    request<AnalysisRunArchive>(`/analysis-runs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  sohCurves: (body: { dataset_name: string; file_names: string[]; max_points?: number }) =>
    send<SohCurvesResult>("/single-model/soh-curves", body),
  batteryAnalysis: (id: string, signal?: AbortSignal) =>
    requestMaybePending<Schema["BatteryAnalysisSummary"]>(
      `/batteries/${encodeURIComponent(id)}/analysis`,
      signal,
    ),
  batteryCycles: (
    id: string,
    start: number,
    end: number | undefined,
    maxPoints?: number,
    signal?: AbortSignal,
  ) =>
    requestMaybePending<Schema["CyclePage"]>(
      `/batteries/${encodeURIComponent(id)}/cycles${qs({ start, end, max_points: maxPoints })}`,
      signal,
    ),
  batteryCycleSamples: (id: string, cycle: number, signal?: AbortSignal) =>
    requestMaybePending<CycleSample>(`/batteries/${encodeURIComponent(id)}/cycles/${cycle}/samples`, signal),
  batteryIncrementalCapacity: (id: string, cycle: number, signal?: AbortSignal) =>
    requestMaybePending<IncrementalCapacity>(
      `/batteries/${encodeURIComponent(id)}/cycles/${cycle}/incremental-capacity`,
      signal,
    ),
  batteryAnalysisIndex: (signal?: AbortSignal) => get<AnalysisIndexStatus>("/batteries/analysis", signal),
  startAnalysisIndexJob: (sourceIds?: string[], force = false, signal?: AbortSignal) =>
    send<Job>(
      "/jobs/analysis-index",
      { ...(sourceIds?.length ? { source_ids: sourceIds } : {}), ...(force ? { force: true } : {}) },
      "POST",
      signal,
    ),
  pauseAnalysisIndexJob: (id: string) => send<Job>(`/jobs/analysis-index/${encodeURIComponent(id)}/pause`),
  resumeAnalysisIndexJob: (id: string) => send<Job>(`/jobs/analysis-index/${encodeURIComponent(id)}/resume`),
  cancelAnalysisIndexJob: (id: string) => send<Job>(`/jobs/analysis-index/${encodeURIComponent(id)}/cancel`),
  batteryClassifications: (
    params: { cursor?: string; limit?: number; source_ids?: string[] } = {},
    signal?: AbortSignal,
  ) =>
    get<Schema["ClassificationPage"]>(`/batteries/classifications${qs({ limit: 200, ...params })}`, signal),
  batteryQuality: (signal?: AbortSignal) => get<Schema["QualityReport"]>("/batteries/quality", signal),
  batteryIntegrity: (signal?: AbortSignal) => get<Schema["IntegrityReport"]>("/batteries/integrity", signal),
  batteryTrajectories: (ids?: string[], limit = 50, signal?: AbortSignal, maxPoints?: number) =>
    send<Schema["TrajectoryPage"]>(
      `/batteries/trajectories${qs({ limit, max_points: maxPoints })}`,
      ids?.length ? { ids } : {},
      "POST",
      signal,
    ),
}

export async function download(path: string, name: string): Promise<void> {
  const response = await fetch(`${root}${path}`)
  if (!response.ok) throw await responseError(response, "下载失败")
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
