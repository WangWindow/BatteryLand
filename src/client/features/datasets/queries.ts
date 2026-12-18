import { type QueryClient, queryOptions } from "@tanstack/react-query"
import type { DatasetDetail, DatasetVersion, SplitParameters, SplitPreview } from "../../../contracts/http/datasets"
import { request } from "../../api/http"

export const datasetsQuery = queryOptions({
  queryKey: ["datasets"],
  queryFn: ({ signal }) => request<DatasetVersion[]>("datasets", { signal }),
  staleTime: 5000,
})

export function datasetQuery(id: string) {
  return queryOptions({
    queryKey: ["dataset", id],
    queryFn: ({ signal }) => request<DatasetDetail>(`datasets/${id}`, { signal }),
    enabled: !!id,
    staleTime: 5000,
  })
}

export function splitQuery(versionId: string, id: string) {
  return queryOptions({
    queryKey: ["split", versionId, id],
    queryFn: ({ signal }) => request<SplitPreview>(`datasets/${versionId}/splits/${id}`, { signal }),
    enabled: !!id,
    staleTime: 3000,
  })
}

export function previewQuery(versionId: string, parameters: SplitParameters) {
  return queryOptions({
    queryKey: ["partition", versionId, parameters],
    queryFn: ({ signal }) =>
      request<SplitPreview>(`datasets/${versionId}/partition`, {
        method: "POST",
        body: JSON.stringify(parameters),
        signal,
      }),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
}

export async function refreshVersions(cache: QueryClient, id: string, removed = false) {
  await Promise.all([
    cache.invalidateQueries({ queryKey: ["datasets"] }),
    cache.invalidateQueries({ queryKey: ["partitions"] }),
    cache.invalidateQueries({ queryKey: ["dataset", id], refetchType: removed ? "none" : "active" }),
    cache.invalidateQueries({ queryKey: ["logs"] }),
  ])
}

export function latestVersions(versions: DatasetVersion[]) {
  const latest = new Map<string, DatasetVersion>()
  for (const v of versions) if (!latest.has(v.datasetId)) latest.set(v.datasetId, v)
  return Array.from(latest.values())
}
