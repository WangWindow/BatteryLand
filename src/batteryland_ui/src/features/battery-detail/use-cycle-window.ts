import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { api, CYCLE_CHART_MAX_POINTS, type CyclePage } from "@/api/client"
import { qk } from "@/lib/query-keys"

/** A zoomed-in window in recorded cycle numbers. */
export type CycleWindow = { start: number; end: number }

/** How long a zoom gesture may keep moving before its window request fires. */
export const ZOOM_SETTLE_MS = 300

/**
 * True when the backend answered the full-range request with a reduced series
 * (`downsampled` plus a returned count pinned at the requested budget); only
 * then does a zoomed window need an exact refetch.
 */
export function isDecimatedCycles(page: CyclePage | undefined | null): boolean {
  if (!page?.downsampled) return false
  return page.returned_count != null && page.max_points != null && page.returned_count === page.max_points
}

/**
 * Refetch one zoomed window of the per-cycle capacity series with exact points.
 * The request waits for a settled zoom, is skipped for series that were never
 * decimated, and keeps the usual pending-analysis polling. While a new window
 * is in flight the chart simply keeps showing the previous data.
 */
export function useCycleZoomWindow({
  batteryId,
  window,
  decimated,
  enabled = true,
  pollMs = 1500,
}: {
  batteryId: string | null
  window: CycleWindow | null
  decimated: boolean
  enabled?: boolean
  pollMs?: number
}) {
  const [settled, setSettled] = useState<CycleWindow | null>(null)
  const valueRef = useRef<CycleWindow | null>(null)

  useEffect(() => {
    const same =
      (window === null && valueRef.current === null) ||
      (window !== null &&
        valueRef.current !== null &&
        valueRef.current.start === window.start &&
        valueRef.current.end === window.end)
    if (same) return
    valueRef.current = window
    const timer = setTimeout(() => setSettled(window), ZOOM_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [window])

  const active = Boolean(batteryId) && decimated && enabled && settled != null && settled.end > settled.start
  const query = useQuery({
    queryKey: qk.batteryCyclesWindow(batteryId, settled?.start, settled?.end),
    enabled: active,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      api.batteryCycles(
        batteryId as string,
        settled?.start ?? 0,
        settled?.end,
        CYCLE_CHART_MAX_POINTS,
        signal,
      ),
    refetchInterval: (state) =>
      state.state.status === "error" ? false : state.state.data?.kind === "pending" ? pollMs : false,
  })

  return {
    page: active && query.data?.kind === "ready" ? query.data.data : undefined,
  }
}
