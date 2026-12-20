import { queryOptions } from "@tanstack/react-query"
import type {
  EvaluationRole,
  Experiment,
  Partition,
  SaveExperiment,
  Submission,
} from "../../../contracts/http/experiments"
import { experimentKinds } from "../../../contracts/http/experiments"
import type { Run } from "../../../contracts/http/runs"
import { request } from "../../api/http"

interface Scope {
  peers?: string[]
  model?: string
  source?: string
  role?: EvaluationRole
  weights?: string
  cutoff?: number
}
export function partitionsQuery(scope: Scope = {}) {
  const { model, source, role, weights, cutoff } = scope
  const params = new URLSearchParams()
  if (scope.peers?.length) params.set("peers", scope.peers.join(","))
  if (model) params.set("model", model)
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
  refetchInterval: (q) => (q.state.data?.some((e) => e.running) ? 1800 : false),
})

export const experimentGroups = {
  all: "全部实验",
  train: experimentKinds.train,
  evaluate: experimentKinds.evaluate,
  transfer: experimentKinds.transfer,
  archived: "已归档",
}
export type ExperimentGroup = keyof typeof experimentGroups
export function inGroup(item: Experiment, group: ExperimentGroup) {
  if (item.kind === "federated") return false
  return group === "archived" ? item.archived : !item.archived && (group === "all" || item.kind === group)
}

export interface ExperimentStart {
  name: string
  yaml?: string
  version: string
  split: string
}

export type ExperimentRequest = ExperimentStart | { experiment: Experiment } | { group: ExperimentGroup }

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
