import { queryOptions } from "@tanstack/react-query"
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

const shortMethod = {
  direct: "源模型直接预测",
  scratch: "从头训练",
  head: "仅预测头",
  full: "全量微调",
  staged: "分阶段微调",
}

export function runTitle(run: Run, compact = false) {
  const { trial, config } = run
  if (!trial || isEvaluation(config)) return `R${run.number} · ${run.name}`
  const label = `R${run.number} · ${shortMethod[trial.method]}`
  if (trial.method === "direct") return `${label} · ${trial.imported ? "W" : "R"}${trial.sourceNumber}`
  const group = `${label} · ${trial.trainCount} 块`
  return compact ? group : `${group} · 种子 ${trial.seed ?? config.seed}`
}

export function queueQuery(page = 1, experiment = "", filter: HistoryFilter = {}) {
  const search = new URLSearchParams({ page: String(page) })
  if (experiment) search.set("experiment", experiment)
  if (filter.search) search.set("search", filter.search)
  if (filter.federated) search.set("federated", "1")
  if (filter.completed) search.set("completed", "1")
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
