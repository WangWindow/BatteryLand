import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { useEffect, useMemo } from "react"
import { api, TRAJECTORY_SERIES_MAX_POINTS } from "@/api/client"
import type { Schema } from "@/api/types"
import { qk } from "@/lib/query-keys"
import type { ClassificationRow } from "./model"
import { trajectorySampleCells } from "./trajectory"

const CLASSIFICATION_PAGE_SIZE = 1000
export const TRAJECTORY_REQUEST_LIMIT = 200

type AutoPager = {
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  isError: boolean
  fetchNextPage: () => Promise<unknown>
}

/** Page through every classification row; the overview aggregates them client side. */
export function useClassifications() {
  const query = useInfiniteQuery({
    queryKey: qk.dataOverviewClassifications(),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.batteryClassifications({ cursor: pageParam, limit: CLASSIFICATION_PAGE_SIZE }, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  useAutoPages(query)
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  return { ...query, items }
}

/**
 * Load exactly the sampled trajectories in parallel chunks. The response is
 * keyed by the sampled ids, so a filter change only fetches the new sample.
 */
export function useSampledTrajectories(cells: ClassificationRow[], ready = true, enabled = true) {
  const sampled = useMemo(() => trajectorySampleCells(cells), [cells])
  const total = useMemo(() => cells.filter((cell) => cell.valid_discharge_points > 0).length, [cells])
  const ids = useMemo(() => sampled.map((cell) => cell.battery_id), [sampled])
  const query = useQuery({
    queryKey: qk.dataOverviewTrajectories(ids),
    queryFn: async ({ signal }) => {
      const chunks: string[][] = []
      for (let index = 0; index < ids.length; index += TRAJECTORY_REQUEST_LIMIT) {
        chunks.push(ids.slice(index, index + TRAJECTORY_REQUEST_LIMIT))
      }
      const pages = await Promise.all(
        chunks.map((chunk) =>
          api.batteryTrajectories(chunk, chunk.length, signal, TRAJECTORY_SERIES_MAX_POINTS),
        ),
      )
      return pages.flatMap((page) => page.items)
    },
    enabled: ready && enabled && ids.length > 0,
    staleTime: 60_000,
  })
  const items = useMemo(() => query.data ?? [], [query.data])
  return {
    ...query,
    items,
    sampled,
    total,
    capped: total > sampled.length,
    loading: ready && (query.isPending || query.isFetching),
  }
}

export function useQuality() {
  return useQuery({
    queryKey: qk.dataOverviewQuality(),
    queryFn: ({ signal }) => api.batteryQuality(signal),
  })
}

export function useIntegrity() {
  return useQuery({
    queryKey: qk.dataOverviewIntegrity(),
    queryFn: ({ signal }) => api.batteryIntegrity(signal),
  })
}

/** Shared with AnalysisIndexControl, which owns polling while a job runs. */
export function useAnalysisIndex() {
  return useQuery({
    queryKey: qk.batteryAnalysisIndex(),
    queryFn: ({ signal }) => api.batteryAnalysisIndex(signal),
  })
}

export function useTrajectoryMap(items: Schema["TrajectoryItem"][]) {
  return useMemo(() => new Map(items.map((item) => [item.battery_id, item])), [items])
}

function useAutoPages(query: AutoPager) {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, isError, fetchNextPage } = query
  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage || isFetchNextPageError || isError) return
    void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, isError, fetchNextPage])
}
