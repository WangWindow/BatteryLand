import type { AnalysisRun, AnalysisRunArchive, AnalysisRunDetail, AnalysisRunMeta, Page } from "../types"
import { get, qs, request, resource, send } from "./request"

const analysisRuns = resource("/analysis-runs")

export const analysisRunsApi = {
  analysisRuns: (
    params: { q?: string; kind?: string; state?: string; page?: number; page_size?: number } = {},
    signal?: AbortSignal,
  ) => get<Page<AnalysisRun>>(`${analysisRuns.list}${qs({ page_size: 50, ...params })}`, signal),
  analysisRunMeta: (signal?: AbortSignal) => get<AnalysisRunMeta>(analysisRuns.under("meta"), signal),
  analysisRun: (id: string, signal?: AbortSignal) => get<AnalysisRunDetail>(analysisRuns.one(id), signal),
  rerunAnalysisRun: (id: string) => send<AnalysisRunDetail>(analysisRuns.under(id, "rerun")),
  archiveAnalysisRun: (id: string) => request<AnalysisRunArchive>(analysisRuns.one(id), { method: "DELETE" }),
}
