import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import { type CellCurve, trajectoryBatchSize } from "../../../contracts/http/observations"
import type { Row } from "./classification"
import { trajectoriesQuery } from "./queries"

interface Batch {
  key: string
  full: boolean
  attempt: number
  read: number
  stopped: boolean
  curves: CellCurve[]
  failures: { digest: string; reason: string }[]
}

/** Cache full curves individually and keep overview requests within the API batch size. */
export function useTrajectories(rows: Row[], full: boolean) {
  const cache = useQueryClient()
  const digests = useMemo(() => rows.map((row) => row.digest), [rows])
  const key = digests.join(",")
  const [batch, setBatch] = useState<Batch>()
  const [retry, setRetry] = useState(0)
  const stop = useRef<() => void>(() => {})
  useEffect(() => {
    if (!key) return
    const queue = key.split(",")
    const size = full ? 1 : trajectoryBatchSize
    const batches = Array.from({ length: Math.ceil(queue.length / size) }, (_, i) =>
      queue.slice(i * size, (i + 1) * size),
    )
    const requests = batches.values()
    const curves: CellCurve[] = []
    const failures: Batch["failures"] = []
    let cancelled = false
    let last = 0
    function publish(stopped = false) {
      const read = curves.length + failures.length
      if (last === read && !stopped && read !== 0) return
      last = read
      setBatch({ key, full, attempt: retry, read, stopped, curves: curves.slice(), failures: failures.slice() })
    }
    async function worker() {
      for (const ids of requests) {
        if (cancelled) break
        try {
          const items = await cache.fetchQuery({ ...trajectoriesQuery(ids, full), retry: false })
          if (cancelled) break
          const byDigest = new Map(items.map((curve) => [curve.digest, curve]))
          for (const digest of ids) {
            const curve = byDigest.get(digest)
            if (curve) curves.push(curve)
            else failures.push({ digest, reason: "索引中缺少容量记录" })
          }
        } catch (error) {
          if (cancelled) break
          for (const digest of ids)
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
    for (let i = 0; i < Math.min(batches.length, 4); i++) void worker()
    return () => {
      cancelled = true
    }
  }, [key, full, retry, cache])
  const current = key === batch?.key && batch.full === full && batch.attempt === retry ? batch : undefined
  const read = current?.read ?? 0
  const stopped = current?.stopped ?? false
  const loading = !stopped && read < digests.length
  return {
    data: current?.curves,
    isLoading: loading && !read,
    stopped,
    read,
    failures: current?.failures ?? [],
    stop: loading ? () => stop.current() : undefined,
    refetch: () => setRetry((v) => v + 1),
  }
}
