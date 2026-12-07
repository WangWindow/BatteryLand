import type {
  DomainShiftAnalysis,
  DomainShiftArchitecture,
  DomainShiftCacheStatus,
  DomainShiftConfig,
  DomainShiftDistribution,
  DomainShiftFeatureSource,
  DomainShiftJob,
  DomainShiftModelOption,
  Schema,
  SohCurvesResult,
} from "../types"
import type { CyclePage, CycleSample, IncrementalCapacity } from "./analysis-types"
import { get, qs, requestMaybePending, resource, send } from "./request"

const batteries = resource("/batteries")
const domainShift = resource("/domain-shift")
const singleModel = resource("/single-model")

export const analysisApi = {
  domainShiftModels: (signal?: AbortSignal) =>
    get<DomainShiftModelOption[]>(domainShift.under("models"), signal),
  domainShiftArchitectures: (signal?: AbortSignal) =>
    get<DomainShiftArchitecture[]>(domainShift.under("architectures"), signal),
  domainShiftCacheStatus: (source_ids: string[], stride: number, context: DomainShiftFeatureSource = {}) =>
    send<DomainShiftCacheStatus>(domainShift.under("cache", "status"), { source_ids, stride, ...context }),
  startDomainShiftBuild: (
    source_ids: string[],
    stride: number,
    workers: number,
    options: DomainShiftFeatureSource & { batch_size?: number; device?: string } = {},
  ) => send<DomainShiftJob>(domainShift.under("jobs"), { source_ids, stride, workers, ...options }),
  domainShiftJob: (id: string, signal?: AbortSignal) =>
    get<DomainShiftJob>(domainShift.under("jobs", id), signal),
  domainShiftAnalysis: (body: DomainShiftConfig) =>
    send<DomainShiftAnalysis>(domainShift.under("analysis"), body),
  domainShiftDistribution: (
    body: DomainShiftConfig & {
      feature: string
      group_by: "dataset" | "domain"
      bins: number
      clip: boolean
    },
  ) => send<DomainShiftDistribution>(domainShift.under("distribution"), body),
  sohCurves: (body: { dataset_name: string; file_names: string[]; max_points?: number }) =>
    send<SohCurvesResult>(singleModel.under("soh-curves"), body),
  batteryAnalysis: (id: string, signal?: AbortSignal) =>
    requestMaybePending<Schema["BatteryAnalysisSummary"]>(batteries.under(id, "analysis"), signal),
  batteryCycles: (
    id: string,
    start: number,
    end: number | undefined,
    maxPoints?: number,
    signal?: AbortSignal,
  ) =>
    requestMaybePending<CyclePage>(
      `${batteries.under(id, "cycles")}${qs({ start, end, max_points: maxPoints })}`,
      signal,
    ),
  batteryCycleSamples: (id: string, cycle: number, signal?: AbortSignal) =>
    requestMaybePending<CycleSample>(batteries.under(id, "cycles", String(cycle), "samples"), signal),
  batteryIncrementalCapacity: (id: string, cycle: number, signal?: AbortSignal) =>
    requestMaybePending<IncrementalCapacity>(
      batteries.under(id, "cycles", String(cycle), "incremental-capacity"),
      signal,
    ),
}
