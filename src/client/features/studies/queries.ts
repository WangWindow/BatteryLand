import { queryOptions } from "@tanstack/react-query"
import type { CreateStudy, Study, StudyDetail, StudyGroup, StudyPlan, StudySpec } from "../../../contracts/http/studies"
import { request } from "../../api/http"

export const studyOptions = queryOptions({
  queryKey: ["studies", "options"],
  queryFn: ({ signal }) => request<StudyGroup[]>("studies/options", { signal }),
  staleTime: 0,
})
export const studiesQuery = queryOptions({
  queryKey: ["studies", "list"],
  queryFn: ({ signal }) => request<Study[]>("studies", { signal }),
  refetchInterval: (q) => (q.state.data?.some((t) => !t.finishedAt) ? 1500 : false),
})
export function detailQuery(id: string) {
  return queryOptions({
    queryKey: ["studies", "details", id],
    enabled: !!id,
    queryFn: ({ signal }) => request<StudyDetail>(`studies/${id}`, { signal }),
    refetchInterval: (q) => (q.state.data && !q.state.data.finishedAt ? 1200 : false),
    staleTime: (q) => (q.state.data?.finishedAt ? 60000 : 0),
  })
}

export const status = {
  queued: "等待调度",
  preparing: "计算中",
  ready: "已完成",
  failed: "未完成",
  interrupted: "中断",
  cancelled: "已取消",
} as const
export function planQuery(spec: StudySpec, enabled: boolean) {
  return queryOptions({
    queryKey: ["studies", "plan", spec],
    enabled,
    gcTime: 6000,
    retry: false,
    queryFn: ({ signal }) => request<StudyPlan>("studies/plan", { signal, method: "POST", body: JSON.stringify(spec) }),
  })
}

export const submit = (input: CreateStudy) =>
  request<StudyDetail>("studies", { method: "POST", body: JSON.stringify(input) })
