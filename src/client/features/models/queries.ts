import { type QueryClient, queryOptions } from "@tanstack/react-query"
import type { ExportOptions, ModelAsset, ModelState } from "../../../contracts/http/models"
import type { SourceModel } from "../../../contracts/http/transfer"
import { request } from "../../api/http"

export const weightsQuery = queryOptions({
  queryKey: ["weights"],
  queryFn: ({ signal }) => request<SourceModel[]>("weights", { signal }),
  refetchInterval: (q) =>
    q.state.data?.some((w) => w.external && ["preparing", "queued"].includes(w.external.state)) ? 1200 : false,
  staleTime: 2500,
})

export async function refreshWeights(client: QueryClient) {
  await Promise.all(
    [["weights"], ["transfer", "sources"], ["logs"], ["activity"], ["runs", "status"]].map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  )
}

export const weightKey = (id: string) => `weights:${id}`

export const modelsQuery = queryOptions({
  queryKey: ["models"],
  queryFn: ({ signal }) => request<ModelAsset[]>("models", { signal }),
  refetchInterval: (q) => (q.state.data?.some((m) => m.finishedAt === null) ? 1200 : false),
  staleTime: 2000,
})

export function convert(id: string, options: ExportOptions) {
  return request<ModelAsset>(`runs/${id}/export`, { method: "POST", body: JSON.stringify(options) })
}
export function upload({ name, file }: { name: string; file: File }) {
  return request<ModelAsset>(`models?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-BatteryLand-Trusted": "yes" },
    body: file,
  })
}
export function cancel(id: string) {
  return request<ModelAsset>(`models/${id}/cancel`, { method: "POST" })
}

export const modelStates: Record<ModelState, string> = {
  queued: "排队中",
  preparing: "处理中",
  cancelled: "已取消",
  failed: "失败",
  ready: "可用",
  interrupted: "已中断",
}
