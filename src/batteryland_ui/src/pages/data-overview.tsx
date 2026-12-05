import { useQueryClient } from "@tanstack/react-query"
import { Loader2, RotateCw } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Schema } from "@/api/types"
import { AnalysisIndexControl } from "@/components/analysis-index-control"
import { SectionHeader } from "@/components/battery-detail/panel"
import { ErrorNotice, PageHeader } from "@/components/common"
import { DataAudits } from "@/components/data-overview/audits"
import { BatteryCatalog } from "@/components/data-overview/catalog"
import { DataComposition } from "@/components/data-overview/composition"
import { BatteryFilterDialog } from "@/components/data-overview/filter-dialog"
import {
  applyFieldFilters,
  type CartItem,
  type ClassificationRow,
  EMPTY_FILTERS,
  type FilterChip,
  type Filters,
  filterCells,
  formatCount,
  hasFilters,
  pushHistory,
  removeFilter,
  sameFilters,
  summarizeCells,
  uniqueCells,
} from "@/components/data-overview/model"
import { OverviewSummary } from "@/components/data-overview/summary"
import { RelativeTrajectory } from "@/components/data-overview/trajectory-chart"
import {
  useAnalysisIndex,
  useClassifications,
  useIntegrity,
  useQuality,
  useSampledTrajectories,
  useTrajectoryMap,
} from "@/components/data-overview/use-overview-data"
import { Button } from "@/components/ui/button"
import { useInView } from "@/lib/use-in-view"

export default function DataOverviewPage() {
  const client = useQueryClient()
  const classifications = useClassifications()
  const index = useAnalysisIndex()
  const quality = useQuality()
  const integrity = useIntegrity()

  const allRows = useMemo(() => uniqueCells(classifications.items), [classifications.items])
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [history, setHistory] = useState<Filters[]>([])
  const [filterOpen, setFilterOpen] = useState(false)
  const [cart, setCart] = useState<CartItem[]>([])
  const [refreshing, setRefreshing] = useState(false)
  const filtered = useMemo(() => filterCells(allRows, filters), [allRows, filters])
  const classificationsReady =
    !classifications.isPending && !classifications.hasNextPage && !classifications.isError
  const [trajectoryRef, trajectoryInView] = useInView<HTMLDivElement>(
    "-200px",
    true,
    classificationsReady ? "ready" : "loading",
  )
  // The sampled trajectories are a large response and a canvas chart far below
  // the fold; defer both until the reader approaches that section.
  const trajectories = useSampledTrajectories(filtered, classificationsReady, trajectoryInView)
  const trajectoryMap = useTrajectoryMap(trajectories.items)
  const counts = useMemo(() => summarizeCells(filtered), [filtered])
  const coverage =
    quality.data?.coverage ??
    (index.data
      ? {
          analyzed: index.data.analyzed,
          total: index.data.total,
          failed: index.data.failed,
          pending: index.data.pending,
        }
      : undefined)

  const invalidateOverview = useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["data-overview"] }),
      client.invalidateQueries({ queryKey: ["battery-analysis-index"] }),
    ])
  }, [client])

  // The manual refresh keeps the 2 MB classification catalogue; that data only
  // changes when the analysis index advances, which the effect below already
  // detects. Re-reading it on every click was the slowest part of the button.
  const refreshOverview = useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["data-overview", "quality"] }),
      client.invalidateQueries({ queryKey: ["data-overview", "integrity"] }),
      client.invalidateQueries({ queryKey: ["data-overview", "trajectories"] }),
      client.invalidateQueries({ queryKey: ["battery-analysis-index"] }),
    ])
  }, [client])

  const lastIndex = useRef<Schema["AnalysisIndexStatus"] | null>(null)
  useEffect(() => {
    const current = index.data
    const previous = lastIndex.current
    if (current && previous && current.analyzed !== previous.analyzed && current.state !== "running") {
      void invalidateOverview()
    }
    lastIndex.current = current ?? previous
  }, [index.data, invalidateOverview])

  function commitFilters(next: Filters) {
    if (sameFilters(next, filters)) return
    const searchOnly = sameFilters({ ...filters, search: next.search }, next)
    const startsSearch = searchOnly && !filters.search.trim() && Boolean(next.search.trim())
    if (!searchOnly || startsSearch) setHistory(pushHistory(history, filters))
    setFilters(next)
  }

  function undoFilters() {
    const previous = history[history.length - 1]
    if (!previous) return
    setHistory(history.slice(0, -1))
    setFilters(previous)
  }

  function clearFilters() {
    if (!hasFilters(filters)) return
    setHistory(pushHistory(history, filters))
    setFilters(EMPTY_FILTERS)
  }

  async function refreshAll() {
    setRefreshing(true)
    try {
      await refreshOverview()
    } finally {
      setRefreshing(false)
    }
  }

  function removeChip(id: FilterChip["id"]) {
    commitFilters(removeFilter(filters, id))
  }

  function addToCart(cell: ClassificationRow) {
    setCart((current) =>
      current.some((item) => item.batteryId === cell.battery_id)
        ? current
        : [
            ...current,
            {
              batteryId: cell.battery_id,
              sourceName: cell.source_name,
              fileName: cell.file_name,
            },
          ],
    )
  }

  const analyzed = index.data?.analyzed ?? 0
  const totalBatteries = index.data?.total ?? 0
  const partial = analyzed > 0 && analyzed < totalBatteries

  let summaryNote: string | null = null
  if (classifications.isPending) summaryNote = "正在读取电池目录…"
  else if (classifications.isFetchingNextPage) {
    summaryNote = `正在读取电池目录（已读取 ${formatCount(allRows.length)} 块）…`
  } else if (partial) {
    summaryNote = `统计基于已分析的 ${formatCount(allRows.length)} 块电池${
      index.data?.state === "running" ? "；分析索引运行中，暂停或完成后自动更新。" : "。"
    }`
  }

  return (
    <div className="ui-root">
      <PageHeader
        title="数据概览"
        description="查看电池构成、容量退化轨迹、目录与数据核验结果。"
        actions={
          <Button variant="outline" size="sm" onClick={() => void refreshAll()} disabled={refreshing}>
            {refreshing ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RotateCw aria-hidden="true" />
            )}
            刷新数据
          </Button>
        }
      />
      <AnalysisIndexControl />
      <ErrorNotice error={classifications.error} />
      <OverviewSummary
        counts={counts}
        pending={classifications.isPending}
        unavailable={Boolean(classifications.error) && !allRows.length}
      />
      {summaryNote && (
        <p className="mt-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          {summaryNote}
        </p>
      )}

      <DataComposition
        allCells={allRows}
        cells={filtered}
        filters={filters}
        loading={classifications.isPending}
        error={classifications.error}
        canUndo={history.length > 0}
        canClear={hasFilters(filters)}
        onApplyValues={(entries) => commitFilters(applyFieldFilters(filters, entries))}
        onRemoveFilter={removeChip}
        onOpenFilters={() => setFilterOpen(true)}
        onUndo={undoFilters}
        onClear={clearFilters}
      />

      <div ref={trajectoryRef}>
        {trajectoryInView ? (
          <RelativeTrajectory
            cells={filtered}
            sampledCells={trajectories.sampled}
            allCells={allRows}
            trajectories={trajectoryMap}
            drawableTotal={trajectories.total}
            capped={trajectories.capped}
            loading={trajectories.loading}
            cellsLoading={classifications.isPending}
            cellsError={classifications.error}
            error={trajectories.error}
            onRetry={() => void trajectories.refetch()}
          />
        ) : (
          <section className="mt-8" aria-labelledby="trajectory-loading-title">
            <SectionHeader
              id="trajectory-loading-title"
              title="相对容量退化轨迹"
              description="每圈最大有效放电容量除以本电池首个有效放电容量；横轴为实际 Cycle 编号。"
            />
            <div className="mt-3 flex h-[420px] items-center justify-center rounded-lg border border-border bg-card px-6 text-center text-sm text-muted-foreground sm:h-[480px]">
              滚动到此处后加载曲线。
            </div>
          </section>
        )}
      </div>

      <BatteryCatalog
        cells={filtered}
        cart={cart}
        loading={classifications.isPending}
        error={classifications.error}
        hasActiveFilters={hasFilters(filters)}
        onAdd={addToCart}
        onRemove={(batteryId) => setCart((current) => current.filter((item) => item.batteryId !== batteryId))}
        onClearCart={() => setCart([])}
        onOpenFilters={() => setFilterOpen(true)}
      />

      <DataAudits
        quality={quality.data}
        integrity={integrity.data}
        coverage={coverage}
        qualityLoading={quality.isPending}
        integrityLoading={integrity.isPending}
        qualityError={quality.error}
        integrityError={integrity.error}
      />

      <BatteryFilterDialog
        open={filterOpen}
        rows={allRows}
        filters={filters}
        filteredCount={filtered.length}
        canUndo={history.length > 0}
        canClear={hasFilters(filters)}
        onChange={commitFilters}
        onClear={clearFilters}
        onUndo={undoFilters}
        onRemoveChip={removeChip}
        onClose={() => setFilterOpen(false)}
      />
    </div>
  )
}
