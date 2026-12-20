import { useState } from "react"
import type { Estimate, RunReport } from "../../../contracts/http/runs"
import { seriesStyle } from "../../charts/series"
import { comparisonLabel } from "../runs/queries"

export interface ModelSeries extends ReturnType<typeof seriesStyle> {
  run: RunReport
  label: string
  hasIntervals: boolean
  values: Map<string, Estimate>
}

export function modelSeries(runs: RunReport[], dark: boolean): ModelSeries[] {
  return runs.map((run, i) => ({
    ...seriesStyle(i, dark),
    run,
    label: comparisonLabel(run, runs),
    hasIntervals: run.estimates.some(({ lower, upper }) => lower != null && upper != null),
    values: new Map(run.estimates.map((row) => [row.digest, row])),
  }))
}

export interface ChartRows {
  models: ModelSeries[]
  rows: Estimate[]
  onPick: (digest: string) => void
  selected: string
}

/** Changing the focus or sort order returns to the page with the selected cell. */
export function usePlotPage<T extends Pick<Estimate, "digest">>(rows: T[], size: number, selected: string) {
  const expected = rows.findIndex((r) => r.digest === selected)
  const [navigation, navigate] = useState({ page: 1, anchor: "", first: "" })
  const first = rows[0]?.digest ?? ""
  const requested =
    navigation.anchor === selected && navigation.first === first
      ? navigation.page
      : Math.floor(Math.max(0, expected) / size) + 1
  const page = Math.max(1, Math.min(requested, Math.ceil(rows.length / size)))
  return {
    items: rows.slice(size * (page - 1), size * page),
    options: {
      current: page,
      pageSize: size,
      total: rows.length,
      showSizeChanger: false,
      hideOnSinglePage: true,
      onChange: (page: number) => navigate({ page, anchor: selected, first }),
    },
  }
}
