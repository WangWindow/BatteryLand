import { useQuery } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { api } from "@/api/client"
import { useTheme } from "@/app/theme"
import { AnalysisIndexControl } from "@/components/analysis-index-control"
import { PageHeader, PageShell } from "@/components/layout"
import { useChartPalette } from "@/features/battery-detail/echarts"
import { isDecimatedCycles } from "@/features/battery-detail/use-cycle-window"
import { CandidatePanel } from "@/features/trends/candidate-panel"
import { ConditionsPanel } from "@/features/trends/conditions-panel"
import {
  absolutePoints,
  type CapacityUnit,
  type ChartSeries,
  type Classification,
  classificationsForIds,
  displayName,
  type FailureEntry,
  MAX_SELECTED,
  relativePoints,
  seriesColor,
  type TrajectoryItem,
  thinSeries,
  uniqueClassifications,
} from "@/features/trends/model"
import { RecordRanges } from "@/features/trends/record-ranges"
import { SelectedPanel } from "@/features/trends/selected-panel"
import { TrajectoryChart } from "@/features/trends/trajectory-chart"
import { useAbsoluteCycles, useAbsoluteCycleWindows } from "@/features/trends/use-absolute-cycles"
import { useTrajectoryDraw } from "@/features/trends/use-trajectory-draw"
import { qk } from "@/lib/query-keys"

async function fetchClassifications(signal: AbortSignal): Promise<Classification[]> {
  const rows: Classification[] = []
  let cursor: string | undefined
  do {
    const page = await api.batteryClassifications({ cursor, limit: 200 }, signal)
    rows.push(...page.items)
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  return rows
}

export default function TrendsPage() {
  const palette = useChartPalette()
  const { resolvedMode } = useTheme()
  const [searchParams] = useSearchParams()
  const batteryParamKey = searchParams.getAll("battery").join("\u0000")
  const initialBatteryIds = useMemo(
    () => (batteryParamKey ? batteryParamKey.split("\u0000") : []),
    [batteryParamKey],
  )
  const candidates = useQuery({
    queryKey: qk.trendsClassifications(),
    queryFn: ({ signal }) => fetchClassifications(signal),
    staleTime: 60_000,
  })
  const unique = useMemo(() => uniqueClassifications(candidates.data ?? []), [candidates.data])

  const [selected, setSelected] = useState<Classification[]>([])
  const [colorIndex, setColorIndex] = useState<Record<string, number>>({})
  const initialSelectionApplied = useRef(false)
  useEffect(() => {
    if (initialSelectionApplied.current) return
    if (candidates.isPending) return
    initialSelectionApplied.current = true
    if (!initialBatteryIds.length) return
    const rows = classificationsForIds(unique.rows, initialBatteryIds)
    if (!rows.length) return
    setSelected(rows)
    setColorIndex(Object.fromEntries(rows.map((row, index) => [row.battery_id, index])))
  }, [candidates.isPending, initialBatteryIds, unique.rows])
  const [unit, setUnit] = useState<CapacityUnit>("relative")
  const [maxCycle, setMaxCycle] = useState<number | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const draw = useTrajectoryDraw()

  const baseColors = useMemo(
    () => [palette.primary, palette.comparison, palette.purple, palette.green, palette.pink],
    [palette],
  )
  const colorOf = useCallback(
    (id: string) => seriesColor(colorIndex[id] ?? 0, baseColors, resolvedMode === "dark"),
    [colorIndex, baseColors, resolvedMode],
  )

  const selectedIds = useMemo(() => new Set(selected.map((row) => row.battery_id)), [selected])
  const selectedById = useMemo(() => new Map(selected.map((row) => [row.battery_id, row])), [selected])
  const drawnById = useMemo(() => {
    const map: Record<string, TrajectoryItem> = {}
    for (const item of draw.state.items) map[item.battery_id] = item
    return map
  }, [draw.state.items])
  const pendingCount = useMemo(
    () => draw.state.items.filter((item) => item.status === "queued" || item.status === "running").length,
    [draw.state.items],
  )

  const readyKey = useMemo(
    () =>
      selected
        .filter((row) => drawnById[row.battery_id]?.status === "ready")
        .map((row) => row.battery_id)
        .join("|"),
    [selected, drawnById],
  )
  const readyIds = useMemo(() => (readyKey ? readyKey.split("|") : []), [readyKey])
  const absolute = useAbsoluteCycles(readyIds, unit === "absolute")
  // Exact per-window series for batteries whose full-range fetch was decimated.
  const decimatedIds = useMemo(() => {
    const set = new Set<string>()
    for (const [id, page] of Object.entries(absolute.series)) {
      if (isDecimatedCycles(page)) set.add(id)
    }
    return set
  }, [absolute.series])
  const windows = useAbsoluteCycleWindows(readyIds, maxCycle, decimatedIds, unit === "absolute")

  const chartSeries = useMemo<ChartSeries[]>(() => {
    const result: ChartSeries[] = []
    for (const row of selected) {
      const item = drawnById[row.battery_id]
      if (item?.status !== "ready") continue
      const points =
        unit === "relative"
          ? relativePoints(item.points, maxCycle)
          : absolutePoints(windows.series[row.battery_id] ?? absolute.series[row.battery_id], maxCycle)
      if (!points.length) continue
      result.push({
        id: row.battery_id,
        name: `${row.source_name} / ${displayName(row.file_name)}`,
        color: colorOf(row.battery_id),
        points: thinSeries(points),
      })
    }
    return result
  }, [selected, drawnById, unit, maxCycle, absolute.series, windows.series, colorOf])

  const unavailable = useMemo(() => {
    let count = 0
    for (const row of selected) {
      const item = drawnById[row.battery_id]
      if (item?.status !== "ready") continue
      const points =
        unit === "relative"
          ? relativePoints(item.points, maxCycle)
          : absolutePoints(windows.series[row.battery_id] ?? absolute.series[row.battery_id], maxCycle)
      if (!points.length) count += 1
    }
    return count
  }, [selected, drawnById, unit, maxCycle, absolute.series, windows.series])

  const statuses = useMemo(() => {
    const map: Record<string, TrajectoryItem> = { ...drawnById }
    if (unit === "absolute") {
      for (const [id, message] of Object.entries(absolute.errors)) {
        if (id === "all") continue
        const current = map[id]
        if (current?.status === "ready") {
          map[id] = { ...current, status: "failed", reason: `逐圈容量读取失败：${message}` }
        }
      }
    }
    return map
  }, [drawnById, unit, absolute.errors])

  const failures = useMemo<FailureEntry[]>(() => {
    const entries: FailureEntry[] = []
    const add = (id: string, message: string) => {
      if (entries.some((entry) => entry.id === id)) return
      const row = selectedById.get(id)
      entries.push({
        id,
        label: row ? `${row.source_name} / ${displayName(row.file_name)}` : id,
        message,
      })
    }
    for (const item of draw.state.items) {
      if (item.status === "failed") add(item.battery_id, item.reason ?? "分析失败。")
      if (item.status === "missing") add(item.battery_id, item.reason ?? "源文件不可用。")
    }
    if (unit === "absolute") {
      for (const [id, message] of Object.entries(absolute.errors)) {
        if (id === "all") {
          entries.push({ id: "cycles", label: "逐圈容量", message })
          continue
        }
        add(id, `逐圈容量读取失败：${message}`)
      }
    }
    return entries
  }, [draw.state.items, absolute.errors, selectedById, unit])

  const chartLoading = draw.state.loading || (unit === "absolute" && absolute.loading)
  const busyLabel = draw.state.loading
    ? pendingCount
      ? `正在分析 ${pendingCount} 块电池；完成后自动更新曲线。`
      : chartSeries.length
        ? "正在读取电池数据…"
        : null
    : unit === "absolute" && absolute.loading && chartSeries.length
      ? "正在读取逐圈容量…"
      : null
  const emptyMessage = dirty
    ? "选择已更改，请重新绘制曲线。"
    : draw.state.cancelled
      ? "已停止读取；没有可绘制的曲线。"
      : draw.state.started && !draw.state.loading
        ? "当前范围内没有可绘制的放电容量点。"
        : "选择电池并点击“绘制曲线”启动对比。"
  const note =
    unavailable > 0 && chartSeries.length > 0 && !(unit === "absolute" && absolute.loading)
      ? `${unavailable} 块电池在当前范围内没有可绘制点。`
      : null

  function stopDrawing(hasDrawing: boolean) {
    draw.reset()
    if (hasDrawing) setDirty(true)
  }

  function addBattery(row: Classification) {
    if (draw.state.loading || selected.length >= MAX_SELECTED || selectedIds.has(row.battery_id)) return
    stopDrawing(draw.state.started)
    setSelected((current) => [...current, row])
    setColorIndex((current) =>
      current[row.battery_id] === undefined
        ? { ...current, [row.battery_id]: Object.keys(current).length }
        : current,
    )
  }

  function removeBattery(id: string) {
    if (draw.state.loading) return
    stopDrawing(draw.state.started)
    setSelected((current) => current.filter((row) => row.battery_id !== id))
    if (focusId === id) setFocusId(null)
  }

  function clearSelected() {
    draw.reset()
    setSelected([])
    setColorIndex({})
    setFocusId(null)
    setDirty(false)
  }

  function startDrawing() {
    if (!selected.length || draw.state.loading) return
    setDirty(false)
    setFocusId(null)
    void draw.start(selected.map((row) => row.battery_id))
  }

  return (
    <PageShell>
      <PageHeader
        title="多曲线对比"
        description="跨来源选择电池，对比放电容量随实际 Cycle 的变化。"
        actions={<AnalysisIndexControl compact />}
      />

      <div className="flex flex-col gap-6">
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(380px,1fr)]">
          <CandidatePanel
            rows={unique.rows}
            skippedDuplicates={unique.skipped}
            loading={candidates.isPending}
            error={candidates.error}
            selectedIds={selectedIds}
            disabled={draw.state.loading}
            full={selected.length >= MAX_SELECTED}
            onAdd={addBattery}
            onRefresh={() => void candidates.refetch()}
            refreshing={candidates.isFetching}
          />
          <SelectedPanel
            selected={selected}
            colorOf={colorOf}
            statuses={statuses}
            failures={failures}
            loading={draw.state.loading}
            cancelled={draw.state.cancelled}
            dirty={dirty}
            focusId={focusId}
            error={draw.state.error}
            onRemove={removeBattery}
            onClear={clearSelected}
            onDraw={startDrawing}
            onCancel={draw.cancel}
            onFocus={(id) => setFocusId((current) => (current === id ? null : id))}
          />
        </div>

        <TrajectoryChart
          unit={unit}
          maxCycle={maxCycle}
          series={chartSeries}
          loading={chartLoading}
          busyLabel={busyLabel}
          focusId={focusId}
          emptyMessage={emptyMessage}
          note={note}
          onUnitChange={setUnit}
          onApplyRange={setMaxCycle}
          onFocus={setFocusId}
        />

        <ConditionsPanel selected={selected} drawn={drawnById} />
        <RecordRanges selected={selected} />
      </div>
    </PageShell>
  )
}
