import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { useEffect, useMemo } from "react"
import { api } from "@/api/client"
import type { Schema } from "@/api/types"

const KEY = "data-overview"
const TRAJECTORY_PAGE_SIZE = 100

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
    queryKey: [KEY, "classifications"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.batteryClassifications({ cursor: pageParam, limit: 200 }, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  useAutoPages(query)
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  return { ...query, items }
}

/** Page through ready trajectories; the endpoint does not expose a total count. */
export function useTrajectories() {
  const query = useInfiniteQuery({
    queryKey: [KEY, "trajectories"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.batteryTrajectoryPage(pageParam, TRAJECTORY_PAGE_SIZE, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 60_000,
  })
  useAutoPages(query)
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  return { ...query, items }
}

export function useQuality() {
  return useQuery({
    queryKey: [KEY, "quality"],
    queryFn: ({ signal }) => api.batteryQuality(signal),
  })
}

export function useIntegrity() {
  return useQuery({
    queryKey: [KEY, "integrity"],
    queryFn: ({ signal }) => api.batteryIntegrity(signal),
  })
}

/** Shared with AnalysisIndexControl, which owns polling while a job runs. */
export function useAnalysisIndex() {
  return useQuery({
    queryKey: ["battery-analysis-index"],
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
