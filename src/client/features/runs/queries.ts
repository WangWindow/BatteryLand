import { queryOptions } from "@tanstack/react-query"
import { methodName } from "../../../contracts/compute/transfer"
import { changingEnvironment, type EnvironmentOperation } from "../../../contracts/http/environments"
import { isEvaluation } from "../../../contracts/http/experiments"
import {
  active,
  type HistoryFilter,
  type Queue,
  type Run,
  type RunDetail,
  type RunReport,
  type RunState,
} from "../../../contracts/http/runs"
import type { Task } from "../../../contracts/http/system"
import { request } from "../../api/http"
import { dateTime } from "../../ui/format"

export const stateNames: Record<RunState, string> = {
  queued: "排队中",
  preparing: "准备中",
  training: "训练中",
  evaluating: "评估中",
  stopping: "停止中",
  cancelled: "已取消",
  interrupted: "已中断",
  failed: "失败",
  succeeded: "已完成",
}

export function trialTitle({ trial }: Pick<Run, "trial">, seed: number) {
  if (!trial) return "主实验"
  const label = methodName[trial.method]
  if (trial.method === "direct") return label
  return `${label} · ${trial.trainCount} 块 · Seed ${trial.seed ?? seed}`
}

export function runTitle(run: Run) {
  if (!run.trial || isEvaluation(run.config)) return run.name
  return trialTitle(run, run.config.seed)
}

/** 同一迁移实验内用策略区分。跨实验比较时保留来源，同名时再附提交时间。 */
export function comparisonLabel(run: Run, group: Run[]) {
  const title = run.trial && group.every((item) => item.experimentId === run.experimentId) ? runTitle(run) : run.name
  if (!group.some((item) => item.id !== run.id && item.name === run.name)) return title
  return `${title} · ${dateTime(run.createdAt)}`
}

export function queueQuery(page = 1, experiment = "", filter: HistoryFilter = {}) {
  const search = new URLSearchParams({ page: String(page) })
  if (experiment) search.set("experiment", experiment)
  if (filter.search) search.set("search", filter.search)
  if (filter.federated) search.set("federated", "1")
  if (filter.completed) search.set("completed", "1")
  if (filter.compareTo) search.set("compareTo", filter.compareTo)
  if (filter.compatibleWith) search.set("compatibleWith", filter.compatibleWith)
  return queryOptions({
    queryKey: ["runs", page, experiment, filter],
    queryFn: ({ signal }) => request<Queue>(`runs?${search}`, { signal }),
    staleTime: 1000,
    refetchInterval: (query) => (query.state.data?.runs.some((run) => active(run.state)) ? 1500 : 20000),
  })
}

export function reportQuery(id: string) {
  return queryOptions({
    queryKey: ["report", id],
    queryFn: ({ signal }) => request<RunReport>(`runs/${id}/report`, { signal }),
    staleTime: Infinity,
    gcTime: 60_000,
  })
}

export function runQuery(id: string) {
  return queryOptions({
    queryKey: ["run", id],
    queryFn: ({ signal }) => request<RunDetail>(`runs/${id}`, { signal }),
    enabled: !!id,
    staleTime: 1000,
    refetchInterval: (query) => (query.state.data && active(query.state.data.state) ? 1100 : false),
  })
}

export const runningQuery = queryOptions({
  queryKey: ["runs", "status"],
  queryFn: ({ signal }) =>
    request<{
      current: (Task & { count: number; queued: number }) | null
      failures: Task[]
      installation: EnvironmentOperation | null
    }>("activity/status", {
      signal,
    }),
  staleTime: 1000,
  refetchInterval: (q) => (q.state.data?.current || changingEnvironment(q.state.data?.installation) ? 1600 : 20000),
})
