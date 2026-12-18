import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import type { CellCurve } from "../../../contracts/http/observations"
import type { Row } from "./classification"
import { trajectoriesQuery } from "./queries"

interface Batch {
  key: string
  attempt: number
  read: number
  stopped: boolean
  curves: CellCurve[]
  failures: { digest: string; reason: string }[]
}

/** Cache each full curve separately. Switching one battery should not reload the other 199. */
export function useTrajectories(rows: Row[], full: boolean) {
  const cache = useQueryClient()
  const digests = useMemo(() => rows.map((row) => row.digest), [rows])
  const key = digests.join(",")
  const summary = useQuery({ ...trajectoriesQuery(digests), enabled: !full && !!digests.length })
  const [batch, setBatch] = useState<Batch>()
  const [retry, setRetry] = useState(0)
  const stop = useRef<() => void>(() => {})
  useEffect(() => {
    if (!key || !full) return
    const queue = key.split(",")
    const ids = queue.values()
    const curves: CellCurve[] = []
    const failures: Batch["failures"] = []
    let cancelled = false
    let last = 0
    function publish(stopped = false) {
      const read = curves.length + failures.length
      if (last === read && !stopped && read !== 0) return
      last = read
      setBatch({ key, attempt: retry, read, stopped, curves: curves.slice(), failures: failures.slice() })
    }
    async function worker() {
      for (const digest of ids) {
        if (cancelled) break
        try {
          const [curve] = await cache.fetchQuery({ ...trajectoriesQuery([digest], true), retry: false })
          if (cancelled) break
          if (!curve) throw new Error("该电池已不在索引中。")
          curves.push(curve)
        } catch (error) {
          if (cancelled) break
          failures.push({ digest, reason: error instanceof Error ? error.message : "读取失败" })
        }
        // Redrawing a large chart on every network response is more costly than the reads.
        if (curves.length + failures.length === queue.length || performance.now() - time > 350) {
          publish()
          time = performance.now()
        }
      }
    }
    let time = performance.now()
    publish()
    stop.current = () => {
      cancelled = true
      publish(true)
    }
    for (let i = 0; i < Math.min(queue.length, 4); i++) void worker()
    return () => {
      cancelled = true
    }
  }, [key, full, retry, cache])
  if (!full) return { ...summary, stop: undefined, read: 0, stopped: false, failures: [] }
  const current = key === batch?.key && batch.attempt === retry ? batch : undefined
  const read = current?.read ?? 0
  const stopped = current?.stopped ?? false
  const loading = !stopped && read < digests.length
  return {
    data: current?.curves,
    error: null,
    isLoading: loading && !read,
    stopped,
    read,
    failures: current?.failures ?? [],
    stop: loading ? () => stop.current() : undefined,
    refetch: () => setRetry((v) => v + 1),
  }
}
