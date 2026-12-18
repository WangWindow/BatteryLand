import { keepPreviousData, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import type { SignalWindow, WindowQuery } from "../../../contracts/http/signals"
import { request } from "../../api/http"

export interface SampleRange {
  start: number
  end: number
}
export interface SignalSource {
  sourceId: string
  fileId: string
  digest: string
  cycle: number
}

export interface ReferenceCycle extends SignalSource {
  points: number
  durationS?: number | null
  label: string
  nominalAh: number | null
}

export function signalRequest(source: SignalSource, range: SampleRange, budget: number) {
  const { sourceId, fileId, digest, cycle } = source
  const params: WindowQuery = { digest, cycle, ...range, budget }
  const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))
  return (signal: AbortSignal) =>
    request<SignalWindow>(`sources/${sourceId}/files/${fileId}/window?${query}`, { signal })
}

export function windowQuery(source: SignalSource, range: SampleRange, budget: number) {
  const read = signalRequest(source, range, budget)
  const { sourceId, fileId, digest, cycle } = source
  return queryOptions({
    queryKey: ["signal", sourceId, fileId, digest, "window", { digest, cycle, ...range, budget }],
    queryFn: ({ signal }) => read(signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 45_000,
  })
}

/** A cycle can end before the shared axis does. Do not stretch it or request nonexistent samples. */
function useTrace(source: SignalSource, points: number, range: SampleRange, budget: number, active: boolean) {
  const end = Math.min(points, range.end)
  const overlaps = range.start < end
  const query = useQuery({
    ...windowQuery(source, { start: range.start, end }, budget),
    enabled: active && budget > 0 && overlaps,
    placeholderData: keepPreviousData,
  })
  return overlaps ? query : undefined
}

/** Each mounted hook belongs to a single cell and cycle. Preserve only its own image during a zoom. */
export function useSignalWindow(
  source: SignalSource,
  points: number,
  nextPoints: number,
  active: boolean,
  reference?: ReferenceCycle,
) {
  const bounds = useRef<HTMLDivElement>(null)
  const cache = useQueryClient()
  const [budget, setBudget] = useState(0)
  const extent = Math.max(points, reference?.points ?? 0)
  const [range, setRange] = useState<SampleRange>({ start: 0, end: extent })
  const [requested, requestRange] = useState(range)
  useEffect(() => {
    if (!active || !bounds.current) return
    const container = bounds.current
    const resize = () => {
      if (container.clientWidth > 0)
        setBudget(Math.min(4096, Math.max(256, Math.round(container.clientWidth / 128) * 128)))
    }
    resize()
    let timer: number
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(resize, 220)
    })
    observer.observe(container)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
    }
  }, [active])

  useEffect(() => {
    if (range === requested) return
    const timer = window.setTimeout(() => requestRange(range), 220)
    return () => window.clearTimeout(timer)
  }, [range, requested])
  const result = useTrace(source, points, requested, budget, active)
  const overlay = useTrace(reference ?? source, reference?.points ?? 0, requested, budget, active)
  const { sourceId, fileId, digest, cycle } = source
  const updating = range !== requested || result?.isFetching || overlay?.isFetching
  useEffect(() => {
    if (!active || !nextPoints || updating || !result?.data || range.start !== 0 || range.end !== extent) return
    const timer = window.setTimeout(() => {
      const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
        .connection
      if (document.hidden || connection?.saveData || connection?.effectiveType?.endsWith("2g")) return
      void cache.prefetchQuery(
        windowQuery({ sourceId, fileId, digest, cycle: cycle + 1 }, { start: 0, end: nextPoints }, budget),
      )
    }, 750)
    return () => window.clearTimeout(timer)
  }, [cache, active, budget, range, extent, nextPoints, result?.data, updating, sourceId, fileId, digest, cycle])
  return {
    bounds,
    range,
    updating,
    result,
    overlay,
    extent,
    requested,
    zoom: (start: number, end: number) => setRange({ start: Math.max(0, start), end: Math.min(extent, end) }),
  }
}

/** Fetch one original row only if it is absent from the current envelope. */
export function useSample(source: SignalSource, sample: number, window: SignalWindow, active: boolean) {
  const offset = window.samples.indexOf(sample)
  const exact = useQuery({
    ...windowQuery(source, { start: sample, end: sample + 1 }, 64),
    enabled: active && offset < 0,
  })
  return offset >= 0 ? { data: window, offset, error: null } : { data: exact.data, offset: 0, error: exact.error }
}
