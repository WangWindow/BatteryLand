import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { api } from "@/api/client"
import { invalidateQueries, qk } from "@/lib/query-keys"

/** Catalog scan status; polls while scanning and invalidates data queries once a scan completes. */
export function useCatalogScan() {
  const client = useQueryClient()
  const lastCompletedCatalog = useRef<string | null>(null)
  const scanQuery = useQuery({
    queryKey: qk.catalogStatus(),
    queryFn: ({ signal }) => api.catalogStatus(signal),
    // Poll while a scan runs; when idle, re-check on window focus instead of
    // spending a request every twenty seconds.
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1_500 : false),
    refetchOnWindowFocus: true,
  })
  const catalogRunning = scanQuery.data?.state === "running"
  useEffect(() => {
    const status = scanQuery.data
    if (status?.state !== "ready") return
    const token = `${status.generation}:${status.completed_at ?? ""}`
    if (lastCompletedCatalog.current === token) return
    lastCompletedCatalog.current = token
    void invalidateQueries(client, qk.sources())
    void invalidateQueries(client, qk.batteriesPrefix())
    void invalidateQueries(client, qk.logicalDatasets())
  }, [scanQuery.data, client])
  return { scanQuery, catalogRunning, isSyncing: catalogRunning }
}
