import { useCallback, useEffect, useRef, useState } from "react"
import { api, TRAJECTORY_SERIES_MAX_POINTS } from "@/api/client"
import { wait } from "./async"
import { MAX_SELECTED, shouldPollTrajectories, TRAJECTORY_POLL_MS, type TrajectoryItem } from "./model"

type DrawState = {
  items: TrajectoryItem[]
  loading: boolean
  error: Error | null
  started: boolean
  cancelled: boolean
}

const INITIAL: DrawState = { items: [], loading: false, error: null, started: false, cancelled: false }

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Request one trajectory page for the picked batteries and keep polling while
 * the backend reports queued or running analyses. Aborting keeps the last page.
 */
export function useTrajectoryDraw() {
  const [state, setState] = useState<DrawState>(INITIAL)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  const cancel = useCallback(() => {
    controller.current?.abort()
    controller.current = null
    setState((current) => (current.loading ? { ...current, loading: false, cancelled: true } : current))
  }, [])

  const reset = useCallback(() => {
    controller.current?.abort()
    controller.current = null
    setState(INITIAL)
  }, [])

  const start = useCallback(async (ids: string[]) => {
    if (!ids.length) return
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setState({ ...INITIAL, loading: true, started: true })
    try {
      for (;;) {
        const page = await api.batteryTrajectories(
          ids,
          Math.min(ids.length, MAX_SELECTED),
          request.signal,
          TRAJECTORY_SERIES_MAX_POINTS,
        )
        if (request.signal.aborted) return
        const pending = shouldPollTrajectories(page.items)
        setState({ items: page.items, loading: pending, error: null, started: true, cancelled: false })
        if (!pending) return
        await wait(TRAJECTORY_POLL_MS, request.signal)
      }
    } catch (error) {
      if (request.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return
      setState((current) => ({ ...current, loading: false, error: asError(error) }))
    } finally {
      if (controller.current === request) controller.current = null
      if (!request.signal.aborted) setState((current) => ({ ...current, loading: false }))
    }
  }, [])

  return { state, start, cancel, reset }
}
