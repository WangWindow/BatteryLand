import { useEffect, useMemo, useRef, useState } from "react"
import { api, CYCLE_CHART_MAX_POINTS, type CyclePage } from "@/api/client"
import { ZOOM_SETTLE_MS } from "@/components/battery-detail/use-cycle-window"
import { mapLimit, wait } from "./async"
import { TRAJECTORY_POLL_MS } from "./model"

const CYCLE_CONCURRENCY = 4

type CyclesState = {
  series: Record<string, CyclePage>
  errors: Record<string, string>
  loading: boolean
}

const EMPTY: CyclesState = { series: {}, errors: {}, loading: false }

type LoadResult = { id: string; page?: CyclePage; pending?: boolean; error?: string }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function loadCycles(id: string, signal: AbortSignal): Promise<LoadResult> {
  try {
    const response = await api.batteryCycles(id, 0, undefined, CYCLE_CHART_MAX_POINTS, signal)
    if (response.kind === "pending") return { id, pending: true }
    return { id, page: response.data }
  } catch (error) {
    if (signal.aborted) throw error
    return { id, error: message(error) }
  }
}

/**
 * Load complete per-cycle discharge capacities for the absolute axis.
 * Results are cached by battery id and pending analyses are retried.
 */
export function useAbsoluteCycles(ids: string[], enabled: boolean): CyclesState {
  const [state, setState] = useState<CyclesState>(EMPTY)
  const cache = useRef(new Map<string, CyclePage>())

  useEffect(() => {
    if (!enabled || !ids.length) return
    const controller = new AbortController()
    let active = true

    const seeded: Record<string, CyclePage> = {}
    for (const id of ids) {
      const page = cache.current.get(id)
      if (page) seeded[id] = page
    }
    const missing = ids.filter((id) => !cache.current.has(id))
    if (!missing.length) {
      setState({ series: seeded, errors: {}, loading: false })
      return () => {
        active = false
        controller.abort()
      }
    }

    setState((current) => ({ series: { ...current.series, ...seeded }, errors: {}, loading: true }))

    void (async () => {
      const errors: Record<string, string> = {}
      let pending = missing
      while (active && pending.length) {
        const results = await mapLimit(pending, CYCLE_CONCURRENCY, controller.signal, (id) =>
          loadCycles(id, controller.signal),
        )
        if (!active) return
        const retry: string[] = []
        for (const result of results) {
          if (result.page) cache.current.set(result.id, result.page)
          if (result.pending) retry.push(result.id)
          if (result.error) errors[result.id] = result.error
        }
        const series: Record<string, CyclePage> = {}
        for (const id of ids) {
          const page = cache.current.get(id)
          if (page) series[id] = page
        }
        setState({ series, errors: { ...errors }, loading: retry.length > 0 })
        pending = retry
        if (pending.length) await wait(TRAJECTORY_POLL_MS, controller.signal)
      }
    })().catch((error) => {
      if (!active || controller.signal.aborted) return
      setState((current) => ({
        ...current,
        loading: false,
        errors: { ...current.errors, all: message(error) },
      }))
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, ids])

  return state
}

type WindowsState = { series: Record<string, CyclePage> }

const EMPTY_WINDOWS: WindowsState = { series: {} }

/**
 * Exact per-battery series for the displayed cycle window `[0, maxCycle]`.
 * Only batteries whose full-range series arrived decimated are refetched; the
 * debounce lets quick range changes settle into a single request and pending
 * analyses keep polling. Series stay silent: failures simply fall back to the
 * decimated overview until the exact answer is cached.
 */
export function useAbsoluteCycleWindows(
  ids: string[],
  maxCycle: number | null,
  decimatedIds: Set<string>,
  enabled: boolean,
): WindowsState {
  const [state, setState] = useState<WindowsState>(EMPTY_WINDOWS)
  const cache = useRef(new Map<string, CyclePage>())
  const targets = useMemo(
    () => (enabled && maxCycle != null ? ids.filter((id) => decimatedIds.has(id)) : []),
    [decimatedIds, enabled, ids, maxCycle],
  )
  const targetsKey = targets.join("|")
  const targetsRef = useRef(targets)
  targetsRef.current = targets

  useEffect(() => {
    const max = maxCycle
    if (!targetsKey || max == null) {
      setState(EMPTY_WINDOWS)
      return
    }
    const controller = new AbortController()
    let active = true

    const timer = setTimeout(() => {
      void (async () => {
        const cacheKey = (id: string) => `${id}@${max}`
        const seeded: Record<string, CyclePage> = {}
        const missing: string[] = []
        for (const id of targetsRef.current) {
          const cached = cache.current.get(cacheKey(id))
          if (cached) seeded[id] = cached
          else missing.push(id)
        }
        if (active) setState({ series: { ...seeded } })
        let pending = missing
        while (active && pending.length) {
          const results = await mapLimit(pending, CYCLE_CONCURRENCY, controller.signal, async (id) => {
            try {
              const response = await api.batteryCycles(id, 0, max, CYCLE_CHART_MAX_POINTS, controller.signal)
              if (response.kind === "pending") return { id, pending: true } as LoadResult
              return { id, page: response.data } as LoadResult
            } catch (error) {
              if (controller.signal.aborted) throw error
              return { id, error: message(error) } as LoadResult
            }
          })
          if (!active) return
          const retry: string[] = []
          for (const result of results) {
            if (result.page) {
              cache.current.set(cacheKey(result.id), result.page)
              seeded[result.id] = result.page
            }
            if (result.pending) retry.push(result.id)
          }
          if (active) setState({ series: { ...seeded } })
          pending = retry
          if (pending.length) await wait(TRAJECTORY_POLL_MS, controller.signal)
        }
        if (active) setState({ series: { ...seeded } })
      })().catch(() => {
        // Aborted or failed mid-flight: the decimated overview keeps drawing.
      })
    }, ZOOM_SETTLE_MS)

    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [maxCycle, targetsKey])

  return state
}
