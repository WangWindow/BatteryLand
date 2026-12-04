import { useEffect, useRef, useState } from "react"
import { api, type CyclePage } from "@/api/client"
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
    const response = await api.batteryCycles(id, 0, undefined, signal)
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
