import type { MetricSpec } from "../http/experiments"

import type { Estimate, Metrics } from "../http/runs"

/** Score the selected observations with the same definitions for stored runs and intersections. */
export function evaluateEstimates(rows: Estimate[], specs?: MetricSpec[]): Metrics | null {
  // The run plan verifies cardinality. A training-only run has no evaluation rows.
  let absolute = 0,
    squared = 0,
    relative = 0,
    covered = 0,
    width = 0
  let n = 0
  for (const { actual, estimate, lower, upper } of rows) {
    if (actual === null) continue
    n++
    const error = Math.abs(estimate - actual)
    absolute += error
    squared += error * error
    relative += error / actual
    if (lower !== null && upper !== null) {
      covered += Number(lower <= actual && actual <= upper)
      width += upper - lower
    }
  }
  if (!n) return null
  if (!Number.isFinite(squared + width + relative)) throw new RangeError("缺少预测或计算结果超出数值范围。")
  const intervals = rows.every((r) => r.actual === null || (r.lower !== null && r.upper !== null))
  const values = { mae: absolute / n, mse: squared / n, rmse: Math.sqrt(squared / n), mape: (relative * 100) / n }
  const requested = specs?.map(({ name, type, k }) => ({
    name,
    percent: type === "mape" || type === "accuracy",
    value:
      type === "accuracy"
        ? (100 *
            rows.filter((r) => r.actual !== null && Math.abs(r.estimate - r.actual) / r.actual <= (k ?? 0)).length) /
          n
        : values[type],
  }))
  return {
    requested,
    evaluated: n,
    mae: values.mae,
    rmse: values.rmse,
    mape: values.mape,
    coverage: intervals ? (covered * 100) / n : null,
    meanWidth: intervals ? width / n : null,
  }
}
