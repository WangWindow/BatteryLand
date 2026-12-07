import type { AnalysisIndexStatus, Job, NodeResources, Schema } from "../types"
import { get, resource, send } from "./request"

const scheduler = resource("/scheduler")
const jobs = resource("/jobs")
const batteries = resource("/batteries")

export const schedulerApi = {
  queue: (signal?: AbortSignal) => get<Schema["Queue"]>(scheduler.under("queue"), signal),
  schedulerJobs: (signal?: AbortSignal) => get<Job[]>(scheduler.under("jobs"), signal),
  clearJobs: (category: Schema["ClearJobsRequest"]["category"]) =>
    send<Schema["ClearJobsResult"]>(scheduler.under("jobs", "clear"), { category }),
  resources: (signal?: AbortSignal) => get<NodeResources[]>(scheduler.under("resources"), signal),
  scheduler: (signal?: AbortSignal) => get<Schema["SchedulerStatus"]>(scheduler.under("status"), signal),
  batteryAnalysisIndex: (signal?: AbortSignal) =>
    get<AnalysisIndexStatus>(batteries.under("analysis"), signal),
  startAnalysisIndexJob: (sourceIds?: string[], force = false, signal?: AbortSignal) =>
    send<Job>(
      jobs.under("analysis-index"),
      { ...(sourceIds?.length ? { source_ids: sourceIds } : {}), ...(force ? { force: true } : {}) },
      "POST",
      signal,
    ),
  pauseAnalysisIndexJob: (id: string) => send<Job>(jobs.under("analysis-index", id, "pause")),
  resumeAnalysisIndexJob: (id: string) => send<Job>(jobs.under("analysis-index", id, "resume")),
  cancelAnalysisIndexJob: (id: string) => send<Job>(jobs.under("analysis-index", id, "cancel")),
}
