import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query"
import type { Purpose } from "../../contracts/http/environments"
import type { EnvironmentStatus, ReaderStatus, TrainingStatus } from "../../contracts/http/signals"
import { request } from "./http"

export type { Purpose }

export type Status = ReaderStatus | TrainingStatus | EnvironmentStatus

function endpoint(purpose: Purpose) {
  return purpose === "reader" ? "compute" : purpose
}

export function environmentQuery(purpose: Purpose) {
  return queryOptions({
    queryKey: [purpose],
    queryFn: ({ signal }) => request<Status>(endpoint(purpose), { signal }),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.state === "preparing" ? 1200 : 5000),
  })
}

export function usePrepareEnvironment(purpose: Purpose) {
  const cache = useQueryClient()
  const { queryKey } = environmentQuery(purpose)
  return useMutation({
    mutationFn: () => request<Status>(`${endpoint(purpose)}/prepare`, { method: "POST" }),
    onMutate: async () => {
      await cache.cancelQueries({ queryKey })
      cache.setQueryData<Status>(
        queryKey,
        (data) =>
          data && {
            ...data,
            state: "preparing",
            phase: "probe",
            failure: null,
            elapsedMs: 0,
            detail: null,
          },
      )
    },
    onSuccess: (updated) => cache.setQueryData(queryKey, updated),
    onSettled: () => cache.invalidateQueries({ queryKey }),
  })
}

export function preparationMessage(status: EnvironmentStatus) {
  const action = status.detail ?? "正在载入并核对计算库"
  return `${action} · 已等待 ${Math.floor(Math.max(0, status.elapsedMs) / 1000)} 秒`
}
