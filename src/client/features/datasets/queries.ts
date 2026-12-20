import { type QueryClient, queryOptions } from "@tanstack/react-query"
import {
  type DatasetDetail,
  type DatasetSummary,
  type DatasetVersion,
  type PartitionSummary,
  partitionLabel,
  type SplitParameters,
  type SplitPreview,
} from "../../../contracts/http/datasets"
import { request } from "../../api/http"

export const datasetsQuery = queryOptions({
  queryKey: ["datasets"],
  queryFn: ({ signal }) => request<DatasetSummary[]>("datasets", { signal }),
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
    cache.invalidateQueries({ queryKey: ["experiments", "references"] }),
    cache.invalidateQueries({ queryKey: ["dataset", id], refetchType: removed ? "none" : "active" }),
    cache.invalidateQueries({ queryKey: ["logs"] }),
  ])
}

export function latestVersions(versions: DatasetVersion[]) {
  const latest = new Map<string, DatasetVersion>()
  for (const v of versions) if (!latest.has(v.datasetId)) latest.set(v.datasetId, v)
  return Array.from(latest.values())
}

export interface PartitionItem {
  id: string
  version: DatasetSummary
  split?: PartitionSummary
  label: string
}

/** 每个入口只指向一个划分。尚未分组的成员直接进入编辑器。 */
export function partitionItems(versions: DatasetSummary[]): PartitionItem[] {
  return versions.flatMap<PartitionItem>((version) => {
    if (!version.partitions.length)
      return [
        {
          id: version.id,
          version,
          label: partitionLabel({ dataset: version.name, version: version.version, split: 1 }),
        },
      ]
    return version.partitions.map((split) => ({
      id: split.id,
      version,
      split,
      label: partitionLabel({
        dataset: version.name,
        version: version.version,
        split: split.version,
        splitName: split.name,
      }),
    }))
  })
}

export function selectedPartition(items: PartitionItem[], version?: string, split?: string) {
  return (
    items.find((i) => i.version.id === version && i.id === split) ??
    items.find((i) => i.version.id === version) ??
    items[0]
  )
}
