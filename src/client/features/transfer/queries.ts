import { queryOptions } from "@tanstack/react-query"
import { active, type SeriesEntry } from "../../../contracts/http/runs"
import type { Diagnosis, SourceModel } from "../../../contracts/http/transfer"
import { request } from "../../api/http"

export const sourcesQuery = queryOptions({
  queryKey: ["transfer", "sources"],
  queryFn: ({ signal }) => request<SourceModel[]>("transfer/sources", { signal }),
  staleTime: 1000,
})

export const domainQuery = (id: string, split: string, seed: number, size: number, cutoff: number) =>
  queryOptions({
    queryKey: ["transfer", "domain", id, split, seed, size, cutoff],
    queryFn: ({ signal }) =>
      request<Diagnosis>(
        `transfer/${encodeURIComponent(id)}/domains/${encodeURIComponent(split)}?seed=${seed}&size=${size}&cutoff=${cutoff}`,
        { signal },
      ),
    staleTime: 60000,
  })

export const seriesQuery = (id: string) =>
  queryOptions({
    queryKey: ["series", id],
    queryFn: ({ signal }) => request<SeriesEntry[]>(`runs/${id}/series`, { signal }),
    refetchInterval: (q) => (q.state.data?.some((r) => active(r.state)) ? 1400 : false),
  })
