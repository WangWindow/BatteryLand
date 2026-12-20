import { queryOptions } from "@tanstack/react-query"
import type { AnalyzedCell, CellCurve, CellPage } from "../../../contracts/http/observations"
import { request } from "../../api/http"

const names = new Intl.Collator("zh-CN", { numeric: true })

/** Fetch summaries first, never the raw PKL or high-resolution curves. */
export function cellsQuery(source: string) {
  return queryOptions({
    queryKey: ["cells", source],
    queryFn: async ({ signal }) => {
      const items = new Map<string, AnalyzedCell>()
      let cursor = ""
      do {
        const params = new URLSearchParams({ source, after: cursor })
        const next: CellPage = await request<CellPage>(`library/cells?${params}`, { signal })
        for (const cell of next.items) items.set(cell.review.digest, cell)
        if (!next.after || next.after <= cursor) break
        cursor = next.after
      } while (!signal.aborted)
      return Array.from(items.values()).sort((a, b) => names.compare(a.group, b.group) || names.compare(a.name, b.name))
    },
    staleTime: 30000,
    gcTime: 120000,
  })
}

async function readCurves(digests: string[], full: boolean, signal: AbortSignal) {
  return request<CellCurve[]>("library/trajectories", {
    method: "POST",
    signal,
    body: JSON.stringify({ digests, full }),
  })
}

export function trajectoriesQuery(digests: string[], full = false) {
  return queryOptions({
    queryKey: ["trajectories", full, digests],
    queryFn: ({ signal }) => readCurves(digests, full, signal),
    enabled: digests.length > 0,
    staleTime: (query) => (query.state.data?.length === digests.length ? Infinity : 0),
    gcTime: 60000,
  })
}
