import { queryOptions } from "@tanstack/react-query"
import type {
  EvaluationRole,
  Experiment,
  Partition,
  SaveExperiment,
  Submission,
  ValidationSummary,
} from "../../../contracts/http/experiments"
import type { Run } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { stateNames } from "../runs/queries"

export function validateExperiment(body: string) {
  return request<ValidationSummary>("experiments/validate", { method: "POST", body })
}

export function experimentState(item: Experiment) {
  if (item.running) return "active"
  if (item.state === "succeeded" && item.runs < item.planned) return "incomplete"
  return item.state ?? "new"
}

export function experimentStatus(item: Experiment) {
  if (experimentState(item) === "incomplete") return item.runs ? "微调记录不全" : "仅保留历史对照"
  return item.state ? stateNames[item.state] : "草稿"
}

export function experimentColor(item: Experiment) {
  const state = experimentState(item)
  if (state === "active") return "link"
  if (state === "succeeded") return "positive"
  if (state === "failed") return "negative"
  if (state === "incomplete" || state === "interrupted") return "caution"
  return "context"
}

interface Scope {
  peers?: string[]
  source?: string
  role?: EvaluationRole
  weights?: string
  cutoff?: number
}
export function partitionsQuery(scope: Scope = {}) {
  const { source, role, weights, cutoff } = scope
  const params = new URLSearchParams()
  if (scope.peers?.length) params.set("peers", scope.peers.join(","))
  if (source) params.set("source", source)
  if (role) params.set("role", role)
  if (weights) params.set("weights", weights)
  if (cutoff !== undefined) params.set("cutoff", String(cutoff))
  return queryOptions({
    queryKey: ["partitions", scope],
    queryFn: ({ signal }) => request<Partition[]>(params.size ? `partitions?${params}` : "partitions", { signal }),
    staleTime: 3000,
  })
}

export const experimentsQuery = queryOptions({
  queryKey: ["experiments"],
  queryFn: ({ signal }) => request<Experiment[]>("experiments", { signal }),
  staleTime: 3000,
  refetchInterval: (q) => (q.state.data?.some((e) => e.running || e.controlsRunning) ? 1800 : false),
})

export const experimentGroups = {
  all: "全部实验",
  archived: "已归档",
}
export type ExperimentGroup = keyof typeof experimentGroups
export type ExperimentStart =
  | { name: string; version: string; split: string; yaml?: string }
  | { name: string; yaml: string }

export type ExperimentRequest =
  | ExperimentStart
  | { experiment: Experiment; taskId?: string }
  | { resume: string }
  | { group: ExperimentGroup }

export function save(input: SaveExperiment, id?: string) {
  return request<Experiment>(id ? `experiments/${id}` : "experiments", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(input),
  })
}

export function submit(id: string, input: Submission) {
  return request<Run>(`experiments/${id}/runs`, { method: "POST", body: JSON.stringify(input) })
}

export function archive(item: Experiment) {
  return request<Experiment>(`experiments/${item.id}/archive`, {
    method: "POST",
    body: JSON.stringify({ revision: item.revision, archived: !item.archived }),
  })
}
