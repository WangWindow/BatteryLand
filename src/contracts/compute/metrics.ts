import type { ExperimentConfig, MetricSpec } from "../http/experiments"
import type { Estimate, MetricScore, Metrics, MetricValues } from "../http/runs"

// DeepPlatform reports MAPE as a fraction and Accuracy as a percentage.
const formats = {
  mae: { unit: "圈", scale: 1 },
  mse: { unit: "圈²", scale: 1 },
  rmse: { unit: "圈", scale: 1 },
  mape: { unit: "%", scale: 100 },
  accuracy: { unit: "%", scale: 1 },
} as const

export function metricLabel(metric: MetricSpec) {
  return metric.name === metric.type && metric.type !== "accuracy" ? metric.name.toUpperCase() : metric.name
}

export function metricUnit(metric: MetricSpec, difference = false) {
  const unit = formats[metric.type]?.unit ?? ""
  return difference && unit === "%" ? "个百分点" : unit
}

export function metricValue(metric: MetricSpec, raw: number | null | undefined) {
  if (raw == null || !Number.isFinite(raw)) return null
  const value = raw * (formats[metric.type]?.scale ?? 1)
  return Number.isFinite(value) ? value : null
}

export function monitorFor(config: ExperimentConfig, stage?: string) {
  if (!("components" in config)) return
  const components = config.components
  return stage === "LP" ? (components?.earlyStopLP ?? components?.earlyStop) : components?.earlyStop
}

export function primaryMetric(config: ExperimentConfig, stage?: string) {
  const monitor = monitorFor(config, stage)?.monitor
  return config.metrics?.find((spec) => spec.name === monitor) ?? config.metrics?.[0]
}

export function higherIsBetter(config: ExperimentConfig, metric: MetricSpec) {
  const stop = monitorFor(config)
  if (stop?.monitor === metric.name && stop.whichIsBetter) return stop.whichIsBetter === "higher"
  return metric.type === "accuracy"
}

/** An alias does not change the definition. Accuracy thresholds do. */
export function metricKey(spec: MetricSpec) {
  return spec.type === "accuracy" ? `${spec.type}:${spec.k}` : spec.type
}

export function metricScores(specs: MetricSpec[] | undefined, values: MetricValues): MetricScore[] {
  const metrics =
    specs ??
    Object.keys(values).flatMap((name) => {
      const type = name.toLowerCase() as MetricSpec["type"]
      return Object.hasOwn(formats, type) ? [{ name, type }] : []
    })
  return metrics.flatMap((spec) => {
    const value = metricValue(spec, values[spec.name])
    return value === null ? [] : [{ ...spec, value, percent: metricUnit(spec) === "%" }]
  })
}

export function resultMetrics(requested: MetricScore[], evaluated: number): Metrics {
  // Retain the short API fields for unaliased metrics in existing runs.
  const fields = requested.filter((spec) => spec.name === spec.type).map((spec) => [spec.name, spec.value])
  return { ...Object.fromEntries(fields), requested, evaluated, coverage: null, meanWidth: null }
}

/** Recompute only the configured measures on the shared, labelled cells. */
export function evaluateEstimates(rows: Estimate[], specs?: MetricSpec[]): Metrics | null {
  const labelled = rows.filter((row): row is Estimate & { actual: number } => row.actual !== null)
  const n = labelled.length
  if (!n) return null
  const mean = (measure: (error: number, actual: number) => number) =>
    labelled.reduce((sum, { estimate, actual }) => sum + measure(Math.abs(estimate - actual), actual), 0) / n
  const calculators = {
    mae: () => mean((error) => error),
    mse: () => mean((error) => error * error),
    rmse: () => Math.sqrt(mean((error) => error * error)),
    mape: () => mean((error, actual) => error / actual),
    accuracy: ({ k }: MetricSpec) => 100 * mean((error, actual) => Number(error <= (k ?? 0) * actual)),
  }
  const values = Object.fromEntries((specs ?? []).map((spec) => [spec.name, calculators[spec.type]?.(spec)]))
  const result = resultMetrics(metricScores(specs, values), n)
  if (labelled.every((r) => r.lower !== null && r.upper !== null)) {
    result.coverage =
      (100 * labelled.filter(({ actual, lower, upper }) => (lower ?? 0) <= actual && actual <= (upper ?? 0)).length) / n
    result.meanWidth = labelled.reduce((sum, { lower, upper }) => sum + (upper ?? 0) - (lower ?? 0), 0) / n
  }
  return result
}
