import type { MetricDisplay } from "../http/components"
import type { ExperimentConfig, MetricSpec } from "../http/experiments"
import type { Estimate, MetricScore, Metrics, MetricValues } from "../http/runs"

import { definitions } from "./components/catalog"

// New runs record their display convention. Use the provider snapshot for older runs.
const formats = new Map(definitions("metric").map((entry) => [entry.type.toLowerCase(), entry.metricDisplay]))
function display<K extends keyof MetricDisplay>(metric: MetricSpec, key: K) {
  return metric.display?.[key] ?? (metric.sourceDigest ? undefined : formats.get(metric.type)?.[key])
}

export function metricLabel(metric: MetricSpec) {
  return metric.name === metric.type ? (display(metric, "label") ?? metric.name) : metric.name
}

export function metricParameters(spec: MetricSpec): MetricSpec["params"] {
  return spec.params ?? (spec.k === undefined ? undefined : { k: spec.k })
}

export function metricBounds(metric: MetricSpec) {
  return { min: display(metric, "minimum"), max: display(metric, "maximum") }
}

export function relativeTolerance(metric: MetricSpec) {
  const key = display(metric, "relative_tolerance")
  const value = key && metricParameters(metric)?.[key]
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined
}

export function metricUnit(metric: MetricSpec, difference = false) {
  const unit = display(metric, "unit") ?? ""
  return difference && unit === "%" ? "个百分点" : unit
}

export function metricValue(metric: MetricSpec, raw: number | null | undefined) {
  if (raw == null || !Number.isFinite(raw)) return null
  const value = raw * (display(metric, "scale") ?? 1)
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
  return display(metric, "higher") ?? false
}

/** Aliases may differ, but the implementation and parameters must match. */
export function metricKey(spec: MetricSpec) {
  return JSON.stringify([spec.type, spec.sourceDigest, metricParameters(spec)], (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
}

export function metricScores(specs: MetricSpec[] | undefined, values: MetricValues): MetricScore[] {
  const metrics =
    specs ??
    Object.keys(values).flatMap((name) => {
      const type = name.toLowerCase()
      return formats.has(type) ? [{ name, type }] : []
    })
  return metrics.flatMap((spec) => {
    const value = metricValue(spec, values[spec.name])
    return value === null ? [] : [{ ...spec, value, percent: metricUnit(spec) === "%" }]
  })
}

export function resultMetrics(
  requested: MetricScore[],
  evaluated: number,
  aggregation: Metrics["aggregation"] = "mean_by_battery",
): Metrics {
  // Retain the short API fields for unaliased metrics in existing runs.
  const fields = requested
    .filter((spec) => spec.name === spec.type && formats.has(spec.type))
    .map((spec) => [spec.name, spec.value])
  return { ...Object.fromEntries(fields), aggregation, requested, evaluated, coverage: null, meanWidth: null }
}

/** Recompute only the configured measures on the shared, labelled cells. */
export function evaluateEstimates(rows: Estimate[], specs?: MetricSpec[]): Metrics | null {
  const labelled = rows.filter((row): row is Estimate & { actual: number } => row.actual !== null)
  const n = labelled.length
  if (!n) return null
  const mean = (measure: (error: number, actual: number) => number) =>
    labelled.reduce((sum, { estimate, actual }) => sum + measure(Math.abs(estimate - actual), actual), 0) / n
  // The provider opts into a statistic. Never infer a formula from a component's name.
  function statistic(spec: MetricSpec) {
    switch (display(spec, "statistic")) {
      case "mean_absolute_error":
        return mean((error) => error)
      case "mean_squared_error":
        return mean((error) => error ** 2)
      case "root_mean_squared_error":
        return Math.sqrt(mean((error) => error ** 2))
      case "mean_absolute_percentage_error":
        return mean((error, actual) => error / Math.max(Math.abs(actual), Number.EPSILON))
      case "relative_hit_percent": {
        const limit = relativeTolerance(spec)
        if (limit !== undefined) return 100 * mean((error, actual) => Number(error <= limit * Math.abs(actual)))
      }
    }
    return null
  }
  const values = Object.fromEntries((specs ?? []).map((spec) => [spec.name, statistic(spec)]))
  const result = resultMetrics(metricScores(specs, values), n)
  if (labelled.every((r) => r.lower !== null && r.upper !== null)) {
    result.coverage =
      (100 * labelled.filter(({ actual, lower, upper }) => (lower ?? 0) <= actual && actual <= (upper ?? 0)).length) / n
    result.meanWidth = labelled.reduce((sum, { lower, upper }) => sum + (upper ?? 0) - (lower ?? 0), 0) / n
  }
  return result
}
