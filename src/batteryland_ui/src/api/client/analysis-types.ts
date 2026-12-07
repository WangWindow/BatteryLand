import type { Schema } from "../types"

/** Per-battery cycle budget for chart series; windows refetch the same budget. */
export const CYCLE_CHART_MAX_POINTS = 4000
/** Per-series budget for multi-battery trajectory requests. */
export const TRAJECTORY_SERIES_MAX_POINTS = 400

export type CyclePage = Schema["CyclePage"]
export type PendingAnalysis = Schema["AnalysisPending"]

/** An on-demand analysis response: 202 responses report work still in progress. */
export type AnalysisResponse<T> =
  | { kind: "ready"; data: T }
  | { kind: "pending"; status: PendingAnalysis["status"] }

export type CycleSample = Schema["CycleSample"]
export type IncrementalCurve = Schema["IncrementalCurve"]
/** The client requests the unfiltered response, so both phase curves are present. */
export type IncrementalCapacity = Schema["IncrementalCapacity"] & {
  charge: Schema["IncrementalCurve"]
  discharge: Schema["IncrementalCurve"]
}
