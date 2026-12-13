import { analysisApi } from "./client/analysis"
import { componentsApi } from "./client/components"
import { datasetsApi } from "./client/datasets"
import { experimentsApi } from "./client/experiments"
import { federatedServerApi } from "./client/federated-server"
import { schedulerApi } from "./client/scheduler"
import { splitsApi } from "./client/splits"
import { systemApi } from "./client/system"

export type {
  AnalysisResponse,
  CyclePage,
  CycleSample,
  IncrementalCapacity,
  IncrementalCurve,
  PendingAnalysis,
} from "./client/analysis-types"
export { CYCLE_CHART_MAX_POINTS, TRAJECTORY_SERIES_MAX_POINTS } from "./client/analysis-types"
export type { ApiFieldError } from "./client/request"
export { ApiError, download, qs, retryQuery } from "./client/request"

/** The frontend API surface, composed from one module per backend domain. */
export const api = {
  ...splitsApi,
  ...datasetsApi,
  ...experimentsApi,
  ...federatedServerApi,
  ...componentsApi,
  ...schedulerApi,
  ...analysisApi,
  ...systemApi,
}
