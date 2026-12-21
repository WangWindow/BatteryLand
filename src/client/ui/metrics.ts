import { metricLabel, metricUnit, primaryMetric, relativeTolerance } from "../../contracts/compute/metrics"
import type { MetricSpec } from "../../contracts/http/experiments"
import type { Run } from "../../contracts/http/runs"
import { decimal } from "./format"

export function metricTitle(spec: MetricSpec) {
  const unit = metricUnit(spec)
  return unit ? `${metricLabel(spec)}（${unit}）` : metricLabel(spec)
}

export function comparisonMetric(spec: MetricSpec) {
  const limit = relativeTolerance(spec)
  return limit === undefined ? metricTitle(spec) : `${metricTitle(spec)} · ±${Number((100 * limit).toPrecision(10))}%`
}

export function scoreText(value: number | undefined | null, unit: string) {
  if (value == null) return "—"
  const number = value !== 0 && Math.abs(value) < 0.1 ? value.toPrecision(4) : decimal(value)
  return !unit ? number : `${number}${unit === "%" ? "" : " "}${unit}`
}

export function runScore(run: Run) {
  const scores = run.metrics?.requested
  const primary = primaryMetric(run.config)
  const score = scores?.find((m) => m.name === primary?.name) ?? scores?.[0]
  if (score) return `${metricLabel(score)} ${scoreText(score.value, metricUnit(score))}`
}
