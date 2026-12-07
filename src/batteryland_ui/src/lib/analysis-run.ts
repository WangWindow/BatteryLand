import type {
  AnalysisRun,
  AnalysisRunDetail,
  AnalysisRunMeta,
  DomainShiftAnalysis,
  DomainShiftConfig,
} from "../api/types"

type RunOption = { value: string; label: string }

const kindFallbacks: Record<string, string> = {
  battery_index: "分析索引",
  domain_shift: "域差异分析",
}

const stateFallbacks: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  paused: "已暂停",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
}

/** Filter options for the kind select; the empty value means all kinds. */
export function kindOptions(meta?: AnalysisRunMeta | null): RunOption[] {
  return [{ value: "", label: "全部类型" }, ...(meta?.kinds ?? [])]
}

/** Filter options for the state select; the empty value means all states. */
export function stateOptions(meta?: AnalysisRunMeta | null): RunOption[] {
  return [{ value: "", label: "全部状态" }, ...(meta?.states ?? [])]
}

/** Backend label for a kind; falls back to the built-in name, then the raw value. */
export function kindLabel(meta: AnalysisRunMeta | null | undefined, kind: string): string {
  return meta?.kinds.find((option) => option.value === kind)?.label ?? kindFallbacks[kind] ?? kind
}

/** Backend label for a state; falls back to the built-in name, then the raw value. */
export function stateLabel(meta: AnalysisRunMeta | null | undefined, state: string): string {
  return meta?.states.find((option) => option.value === state)?.label ?? stateFallbacks[state] ?? state
}

/**
 * Step progress as text. Only battery-index runs carry step counters;
 * domain-shift runs report 0 / 0 and render as "—" in the list. Runs that have
 * not started may report null counters; they render as "—" too.
 */
export function progressText(
  run: Pick<AnalysisRun, "progress_done" | "progress_total" | "progress_unit">,
): string | null {
  const total =
    typeof run.progress_total === "number" && Number.isFinite(run.progress_total) ? run.progress_total : 0
  const done =
    typeof run.progress_done === "number" && Number.isFinite(run.progress_done) ? run.progress_done : 0
  if (!run.progress_unit && total === 0 && done === 0) return null
  const unit = run.progress_unit ? ` ${run.progress_unit}` : ""
  return `${done.toLocaleString()} / ${total.toLocaleString()}${unit}`
}

/** Completion percentage for the subtle list bar; null when there is nothing to compare. */
export function progressPercent(run: Pick<AnalysisRun, "progress_done" | "progress_total">): number | null {
  const total =
    typeof run.progress_total === "number" && Number.isFinite(run.progress_total) ? run.progress_total : 0
  const done =
    typeof run.progress_done === "number" && Number.isFinite(run.progress_done) ? run.progress_done : 0
  if (total <= 0) return null
  return Math.min(100, Math.round((done / total) * 100))
}

function compact(value: string): string {
  return value.replace(/[\s%％,，]/g, "")
}

/**
 * List rows already show 名称/类型/状态/进度; keep the stored summary only when
 * it adds information (e.g. failure counts), dropping pure progress repeats.
 */
export function rowSummary(run: AnalysisRun): string | null {
  const text = run.summary?.trim()
  if (!text) return null
  const progress = progressText(run)
  if (progress && compact(text).includes(compact(progress))) return null
  const percent = progressPercent(run)
  if (percent !== null && compact(text) === String(percent)) return null
  return text
}

export type CoverageSource = {
  source_id: string
  name: string
  total: number
  analyzed: number
  failed: number
  pending: number
}

export type IndexCoverage = {
  coverage: { analyzed: number; failed: number; pending: number; total: number }
  sources: CoverageSource[]
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** Coverage block of a stored battery-index result; null when absent or malformed. */
export function indexCoverage(result: unknown): IndexCoverage | null {
  if (!result || typeof result !== "object") return null
  const record = result as Record<string, unknown>
  const raw = record.coverage
  if (!raw || typeof raw !== "object") return null
  const coverageRecord = raw as Record<string, unknown>
  const analyzed = count(coverageRecord.analyzed)
  const failed = count(coverageRecord.failed)
  const pending = count(coverageRecord.pending)
  const total = count(coverageRecord.total)
  if (analyzed === null || failed === null || pending === null || total === null) return null
  const rawSources = Array.isArray(record.sources) ? record.sources : []
  const sources: CoverageSource[] = []
  for (const item of rawSources) {
    if (!item || typeof item !== "object") continue
    const source = item as Record<string, unknown>
    const sourceId = typeof source.source_id === "string" ? source.source_id : null
    if (!sourceId) continue
    sources.push({
      source_id: sourceId,
      name: typeof source.name === "string" ? source.name : sourceId,
      total: count(source.total) ?? 0,
      analyzed: count(source.analyzed) ?? 0,
      failed: count(source.failed) ?? 0,
      pending: count(source.pending) ?? 0,
    })
  }
  return { coverage: { analyzed, failed, pending, total }, sources }
}

/** id → 数据源 name, taken from whichever stored result shape carries names. */
export function sourceNames(result: unknown): Map<string, string> {
  const names = new Map<string, string>()
  if (!result || typeof result !== "object") return names
  const record = result as Record<string, unknown>
  const rawSources = Array.isArray(record.sources) ? record.sources : []
  for (const item of rawSources) {
    if (!item || typeof item !== "object") continue
    const source = item as Record<string, unknown>
    if (typeof source.source_id === "string" && typeof source.name === "string") {
      names.set(source.source_id, source.name)
    }
  }
  const rawDatasets = Array.isArray(record.datasets) ? record.datasets : []
  for (const item of rawDatasets) {
    if (!item || typeof item !== "object") continue
    const dataset = item as Record<string, unknown>
    if (typeof dataset.source_id === "string" && typeof dataset.name === "string") {
      names.set(dataset.source_id, dataset.name)
    }
  }
  return names
}

/** Stored domain-shift analysis payload; null when the run has no usable result yet. */
export function storedAnalysis(result: unknown): DomainShiftAnalysis | null {
  if (!result || typeof result !== "object") return null
  const record = result as Record<string, unknown>
  if (!record.summary || typeof record.summary !== "object") return null
  // The analysis_runs.result column stores either run kind; the summary marker
  // is the only cheap discriminator before rendering the typed payload.
  return result as DomainShiftAnalysis
}

/** Feature space of a stored domain-shift result; null when it cannot be told apart. */
export function storedFeatureSpace(result: unknown): "physical" | "model" | null {
  if (!result || typeof result !== "object") return null
  const record = result as Record<string, unknown>
  const representation = record.representation
  if (representation && typeof representation === "object") {
    const space = (representation as Record<string, unknown>).feature_space
    if (space === "physical" || space === "model") return space
  }
  return record.model_analysis ? "model" : null
}

export type ParamRow = { label: string; value: string }

function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function namedList(ids: string[], names: Map<string, string>): string {
  return ids.map((id) => names.get(id) ?? id).join("、")
}

function percent(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value) ? `${Math.round(value * 100)}%` : null
}

function representationOf(detail: AnalysisRunDetail): Record<string, unknown> | null {
  const representation =
    typeof detail.result === "object" && detail.result !== null
      ? (detail.result as Record<string, unknown>).representation
      : null
  return representation && typeof representation === "object"
    ? (representation as Record<string, unknown>)
    : null
}

/**
 * Compact parameter rows for the detail header.
 *
 * Battery-index runs report 范围 and 强制重建; domain-shift runs surface the
 * request fields that change the analysis (datasets, granularity, sampling and
 * the model-specific projection settings), with dataset names resolved through
 * the stored result when available.
 */
export function parameterRows(detail: AnalysisRunDetail): ParamRow[] {
  const names = sourceNames(detail.result)
  if (detail.kind === "battery_index") {
    const ids = stringIds(detail.params.source_ids)
    const rows: ParamRow[] = [{ label: "范围", value: ids.length ? namedList(ids, names) : "全部电池" }]
    rows.push({ label: "强制重建", value: detail.params.force ? "是" : "否" })
    return rows
  }
  const params = detail.params as Partial<DomainShiftConfig>
  const representation = representationOf(detail)
  const space = storedFeatureSpace(detail.result)
  const rows: ParamRow[] = []
  if (space) rows.push({ label: "特征空间", value: space === "model" ? "模型特征" : "物理特征" })
  const sourceIds = stringIds(params.source_ids)
  const targetIds = stringIds(params.target_ids)
  if (sourceIds.length) rows.push({ label: "源域数据集", value: namedList(sourceIds, names) })
  if (targetIds.length) rows.push({ label: "目标域数据集", value: namedList(targetIds, names) })
  if (params.level) {
    const cell = params.level === "cell"
    rows.push({
      label: "分析粒度",
      value: cell ? "电池级" : space === "model" ? "窗口级" : "循环级",
    })
  }
  if (typeof params.stride === "number")
    rows.push({ label: "采样步长", value: params.stride === 1 ? "1（全部）" : String(params.stride) })
  if (typeof params.max_cycles === "number")
    rows.push({
      label: "每电池最多循环数",
      value: params.max_cycles === 0 ? "不限" : String(params.max_cycles),
    })
  const coverage = percent(params.minimum_coverage)
  if (coverage) rows.push({ label: "最低覆盖率", value: coverage })
  const model = representation?.model
  if (model && typeof model === "object") {
    const modelRecord = model as Record<string, unknown>
    const checkpoint = representation?.checkpoint_name
    const label =
      representation?.weight_source === "random"
        ? `${modelRecord.model_type ?? "模型"}（随机初始化）`
        : checkpoint
          ? `${modelRecord.model_type ?? "模型"} · ${checkpoint}`
          : String(modelRecord.model_type ?? "模型")
    rows.push({ label: "模型", value: label })
  }
  if (params.projection_method)
    rows.push({
      label: "降维方法",
      value: params.projection_method === "pca" ? "PCA" : "t-SNE（PCA 预降维）",
    })
  if (typeof params.pool_dim === "number") rows.push({ label: "池化维度", value: String(params.pool_dim) })
  if (params.projection_method === "tsne" && typeof params.pca_dim === "number")
    rows.push({ label: "PCA 预降维维度", value: String(params.pca_dim) })
  if (params.projection_method === "tsne" && typeof params.tsne_perplexity === "number")
    rows.push({ label: "Perplexity", value: String(params.tsne_perplexity) })
  return rows
}
