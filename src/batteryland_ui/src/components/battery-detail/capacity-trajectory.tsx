import type { EChartsCoreOption as EChartsOption } from "echarts/core"
import { GitCompareArrows, Loader2, Maximize2, RotateCw, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef } from "react"
import { Button } from "@/components/ui/button"
import { axisUnit, tooltipStyle, useChartPalette, useZoomableEChart } from "./echarts"
import type { CapacityUnit, CycleRow, TrajectoryWindow } from "./model"
import {
  capacityPoints,
  capacityRange,
  capacityValue,
  EARLY_CYCLES,
  EOL_HALF_WINDOW,
  finiteNumber,
  formatCount,
  formatValue,
  stripPkl,
  trajectoryDomain,
} from "./model"
import { SectionHeader, Segmented } from "./panel"
import { type CycleWindow, ZOOM_SETTLE_MS } from "./use-cycle-window"
import { isZoomed, type ZoomRange } from "./zoom"

export type TrajectoryBattery = {
  name: string
  sourceName: string
  rows: CycleRow[]
  baseline: number | null
  label: number | null
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function ChartEmpty({ message }: { message: string }) {
  return (
    <div className="flex h-[360px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
      {message}
    </div>
  )
}

export function CapacityTrajectory({
  battery,
  comparison,
  comparisonPending = false,
  comparisonError,
  pending = false,
  error,
  unit,
  window,
  plotRows,
  comparisonPlotRows,
  selectedNumber,
  onUnitChange,
  onWindowChange,
  onZoomWindow,
  onSelectCycle,
  onPickComparison,
  onClearComparison,
  onRetry,
  onRetryComparison,
}: {
  battery: TrajectoryBattery | null
  comparison?: TrajectoryBattery | null
  comparisonPending?: boolean
  comparisonError?: unknown
  pending?: boolean
  error?: unknown
  unit: CapacityUnit
  window: TrajectoryWindow
  /** Exact zoom-window rows replacing the decimated overview while zoomed. */
  plotRows?: CycleRow[] | null
  comparisonPlotRows?: CycleRow[] | null
  selectedNumber?: number | null
  onUnitChange: (unit: CapacityUnit) => void
  onWindowChange: (window: TrajectoryWindow) => void
  onZoomWindow?: (window: CycleWindow | null) => void
  onSelectCycle: (number: number) => void
  onPickComparison: () => void
  onClearComparison: () => void
  onRetry: () => void
  onRetryComparison: () => void
}) {
  const palette = useChartPalette()
  const rows = battery?.rows ?? []
  const comparisonRows = comparison?.rows ?? []
  const currentPlot = plotRows?.length ? plotRows : rows
  const comparisonPlot = comparisonPlotRows?.length ? comparisonPlotRows : comparisonRows
  const baseline = battery?.baseline ?? null
  const comparisonBaseline = comparison?.baseline ?? null
  const batteryName = battery?.name ?? null
  const batterySource = battery?.sourceName ?? null
  const comparisonName = comparison?.name ?? null
  const comparisonSource = comparison?.sourceName ?? null
  const comparisonLabel = comparison?.label ?? null
  const currentRange = useMemo(() => capacityRange(rows), [rows])
  const comparisonRange = useMemo(() => capacityRange(comparisonRows), [comparisonRows])
  const label = battery?.label ?? null
  const currentLabel = finiteNumber(label) && label > 0 ? label : null
  const compareLabel =
    comparisonLabel != null && finiteNumber(comparisonLabel) && comparisonLabel > 0 ? comparisonLabel : null
  const points = useMemo(() => capacityPoints(currentPlot, unit, baseline), [currentPlot, unit, baseline])
  const comparisonPoints = useMemo(
    () => capacityPoints(comparisonPlot, unit, comparisonBaseline),
    [comparisonPlot, unit, comparisonBaseline],
  )
  const domain = useMemo(
    () =>
      trajectoryDomain(window, {
        early: EARLY_CYCLES,
        last: currentRange.last,
        label,
        compareLast: comparisonRange.last,
        compareLabel: comparisonLabel,
      }),
    [comparisonLabel, comparisonRange.last, currentRange.last, label, window],
  )

  const option = useMemo(() => {
    const series: Record<string, unknown>[] = [
      {
        name: batteryName ? `${batterySource} / ${stripPkl(batteryName)}` : "当前电池",
        type: "line",
        data: points,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 6,
        connectNulls: false,
        sampling: points.length > 2000 ? "lttb" : undefined,
        lineStyle: { width: 2, color: palette.primary },
        itemStyle: { color: palette.primary },
        emphasis: { focus: "series", scale: 1.8 },
        z: 3,
        markLine: (() => {
          const currentLabel = label != null && label > 0 ? label : null
          const compareLabel = comparisonLabel != null && comparisonLabel > 0 ? comparisonLabel : null
          if (currentLabel == null && compareLabel == null) return undefined
          if (currentLabel != null && compareLabel != null && currentLabel === compareLabel) {
            return {
              silent: true,
              symbol: ["none", "none"],
              lineStyle: { color: palette.warning, type: "dashed", width: 1.2 },
              label: { show: false },
              data: [{ xAxis: currentLabel }],
            }
          }
          const lines = []
          if (currentLabel != null) {
            lines.push({
              xAxis: currentLabel,
              lineStyle: { color: palette.success, type: "dashed", width: 1.2 },
              label: { show: false },
            })
          }
          if (compareLabel != null) {
            lines.push({
              xAxis: compareLabel,
              lineStyle: { color: palette.warning, type: "dashed", width: 1.2 },
              label: { show: false },
            })
          }
          return {
            silent: true,
            symbol: ["none", "none"],
            data: lines,
          }
        })(),
      },
    ]
    if (comparisonPoints.length) {
      series.push({
        name: `${comparisonSource} / ${stripPkl(comparisonName ?? "")}`,
        type: "line",
        data: comparisonPoints,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 5,
        connectNulls: false,
        sampling: comparisonPoints.length > 2000 ? "lttb" : undefined,
        lineStyle: { width: 1.7, color: palette.comparison, type: "dashed" },
        itemStyle: { color: palette.comparison },
        emphasis: { focus: "series", scale: 1.8 },
        z: 2,
      })
    }
    series.push({
      id: "selected-cycle",
      name: "当前 Cycle",
      type: "scatter",
      data: [],
      symbolSize: 10,
      itemStyle: { color: palette.primary, borderColor: palette.surface, borderWidth: 2 },
      z: 10,
      tooltip: { show: false },
    })
    const seriesNames = series.map((item) => item.name).filter((name) => name !== "当前 Cycle")

    return {
      animation: false,
      color: [palette.primary, palette.comparison],
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
      },
      grid: { left: 58, right: 22, top: seriesNames.length > 1 ? 36 : 22, bottom: 42 },
      legend: {
        show: seriesNames.length > 1,
        data: seriesNames,
        top: 2,
        left: 0,
        type: "scroll",
        width: "94%",
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 3,
        itemGap: 16,
        textStyle: { color: palette.muted, fontSize: 12 },
      },
      tooltip: {
        trigger: "axis",
        ...tooltipStyle(palette),
        axisPointer: { type: "line", lineStyle: { color: palette.muted, opacity: 0.45 } },
        formatter: (raw: unknown) => {
          const params = Array.isArray(raw) ? raw : [raw]
          const first = params[0] as { value?: unknown } | undefined
          const point = Array.isArray(first?.value) ? first.value : null
          if (!point) return ""
          const cycle = point[0]
          const lines = [`Cycle ${formatCount(Number(cycle))}`]
          for (const entry of params as { color?: string; seriesName?: string; value?: unknown }[]) {
            if (entry.seriesName === "当前 Cycle") continue
            const value = Array.isArray(entry.value) ? entry.value[1] : null
            if (!finiteNumber(value)) continue
            lines.push(
              `${entry.seriesName ?? ""}  ${formatValue(value, unit === "relative" ? 1 : 4)}${unit === "relative" ? "%" : " Ah"}`,
            )
          }
          return lines.map(escapeText).join("\n")
        },
      },
      xAxis: {
        type: "value",
        min: domain[0],
        max: domain[1],
        name: "Cycle",
        nameLocation: "middle",
        nameGap: 28,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatCount(value),
        },
        axisLine: { lineStyle: { color: palette.border } },
        axisTick: { show: false },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: axisUnit(unit),
        nameLocation: "middle",
        nameGap: 44,
        nameRotate: 90,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatValue(value, unit === "relative" ? 1 : 4),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.border, opacity: 0.55 } },
        scale: false,
        min: 0,
      },
      series,
    } as EChartsOption
  }, [
    batteryName,
    batterySource,
    comparisonLabel,
    comparisonName,
    comparisonPoints,
    comparisonSource,
    domain,
    label,
    palette,
    points,
    unit,
  ])

  const onClick = (params: { componentType?: string; value?: unknown }) => {
    if (params.componentType === "markLine") return
    const value = params.value
    if (!Array.isArray(value) || !finiteNumber(value[0])) return
    onSelectCycle(value[0])
  }

  // Translate settled zoom gestures into cycle windows so the page can refetch
  // exact points; reporting is debounced and deduplicated per window.
  const zoomWindowRef = useRef<CycleWindow | null>(null)
  const zoomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (zoomTimerRef.current != null) clearTimeout(zoomTimerRef.current)
    },
    [],
  )
  const handleZoomRange = useCallback(
    (range: ZoomRange) => {
      if (!onZoomWindow) return
      let next: CycleWindow | null = null
      if (isZoomed(range)) {
        const [domainStart, domainEnd] = domain
        const span = domainEnd - domainStart
        if (span > 0) {
          const start = Math.max(domainStart, Math.floor(domainStart + (span * range.start) / 100))
          const end = Math.min(domainEnd, Math.ceil(domainStart + (span * range.end) / 100))
          if (end > start) next = { start, end }
        }
      }
      const previous = zoomWindowRef.current
      if (
        previous === next ||
        (previous !== null && next !== null && previous.start === next.start && previous.end === next.end)
      ) {
        return
      }
      zoomWindowRef.current = next
      if (zoomTimerRef.current != null) clearTimeout(zoomTimerRef.current)
      zoomTimerRef.current = setTimeout(() => {
        zoomTimerRef.current = null
        onZoomWindow(next)
      }, ZOOM_SETTLE_MS)
    },
    [domain, onZoomWindow],
  )

  const chart = useZoomableEChart(option, {
    onClick,
    onZoomRange: handleZoomRange,
    resetKey: `${unit}|${window}|${batterySource}/${batteryName}|${comparisonSource}/${comparisonName}|${label}|${comparisonLabel}`,
  })
  const selectedValue = useMemo(() => {
    if (selectedNumber == null) return null
    const row =
      currentPlot.find((item) => item.number === selectedNumber) ??
      rows.find((item) => item.number === selectedNumber)
    return row ? capacityValue(row.discharge, unit, baseline) : null
  }, [currentPlot, rows, selectedNumber, unit, baseline])
  const setSeriesData = chart.setSeriesData
  useEffect(() => {
    setSeriesData(
      "selected-cycle",
      selectedNumber != null && selectedValue != null ? [[selectedNumber, selectedValue]] : [],
    )
  }, [selectedNumber, selectedValue, setSeriesData])

  const hasData = points.length > 0 || comparisonPoints.length > 0
  const emptyMessage =
    unit === "relative" && !(finiteNumber(baseline) && baseline > 0)
      ? "当前电池没有有效放电容量，无法计算相对容量。"
      : "此范围没有详细容量记录。"

  const note: string[] = []
  if (label != null && currentRange.last != null && label > currentRange.last) {
    note.push(
      `当前电池详细曲线到 Cycle ${formatCount(currentRange.last)}；EOL 标签位于 Cycle ${formatCount(label)}，其间没有容量记录。`,
    )
  }
  if (comparisonLabel != null && comparisonRange.last != null && comparisonLabel > comparisonRange.last) {
    note.push(
      `对照电池详细曲线到 Cycle ${formatCount(comparisonRange.last)}；对照 EOL 位于 Cycle ${formatCount(comparisonLabel)}。`,
    )
  }
  if (comparisonSource != null && comparisonSource !== batterySource && unit === "relative") {
    note.push("跨来源对比按各自首个有效放电容量归一化，测试条件可能不同。")
  }
  if (batterySource === "CALB" && currentLabel != null) {
    note.push("CALB 标签使用另一份容量记录与 90% SOH 提取；现有标签文件未记录逐电池生成方式。")
  }

  return (
    <section className="mt-8" aria-labelledby="capacity-trajectory-title">
      <SectionHeader
        id="capacity-trajectory-title"
        title="容量轨迹"
        description="每个点为该 cycle 记录的最大放电容量；点击曲线上的点查看该循环采样。滚轮缩放横轴，拖动平移，双击恢复全程。"
        actions={
          <Segmented
            label="容量单位"
            value={unit}
            onChange={onUnitChange}
            options={[
              { value: "relative", label: "相对容量 %" },
              { value: "absolute", label: "容量 Ah" },
            ]}
          />
        }
      />
      <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <Segmented
            label="观察范围"
            value={window}
            onChange={onWindowChange}
            options={[
              { value: "all", label: "全程" },
              { value: "early", label: `前 ${EARLY_CYCLES} cycle` },
              {
                value: "eol",
                label: `EOL ±${EOL_HALF_WINDOW}`,
                title: currentLabel == null ? "数据集未提供 EOL 标签" : undefined,
              },
            ]}
            disabledValues={currentLabel == null ? ["eol"] : []}
          />
          {chart.zoomed && (
            <Button
              variant="ghost"
              size="xs"
              onClick={chart.reset}
              title="也可以双击图表或按 0"
              aria-label="恢复容量轨迹全程"
            >
              <Maximize2 aria-hidden="true" />
              恢复全程
            </Button>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-1.5">
            <Button
              variant={comparison ? "secondary" : "outline"}
              size="sm"
              className="min-w-0"
              onClick={onPickComparison}
              title="选择对照电池"
            >
              {comparisonPending ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <GitCompareArrows aria-hidden="true" />
              )}
              <span className="max-w-52 truncate">
                {comparison
                  ? `${comparison.sourceName} / ${stripPkl(comparison.name)}`
                  : comparisonPending
                    ? "对照电池读取中…"
                    : comparisonError
                      ? "对照电池不可用"
                      : "添加对照电池"}
              </span>
            </Button>
            {Boolean(comparison || comparisonPending || comparisonError) && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="移除对照电池"
                title="移除对照电池"
                onClick={onClearComparison}
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        {(currentLabel != null || compareLabel != null) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            {currentLabel != null && compareLabel != null && currentLabel === compareLabel ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 border-t border-dashed border-warning" aria-hidden="true" />
                两电池 EOL {formatCount(currentLabel)}
              </span>
            ) : (
              <>
                {currentLabel != null && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-4 border-t border-dashed border-success" aria-hidden="true" />
                    EOL {formatCount(currentLabel)}
                  </span>
                )}
                {compareLabel != null && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-4 border-t border-dashed border-warning" aria-hidden="true" />
                    对照 EOL {formatCount(compareLabel)}
                  </span>
                )}
              </>
            )}
          </div>
        )}
        {pending ? (
          <div
            className="flex h-[360px] items-center justify-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            正在读取逐圈容量记录…
          </div>
        ) : error ? (
          <div className="flex h-[360px] flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-destructive">
              {error instanceof Error ? error.message : "逐圈容量记录读取失败。"}
            </p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : !hasData ? (
          <ChartEmpty message={emptyMessage} />
        ) : (
          <div
            ref={chart.host}
            className="h-[360px] w-full rounded-md focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none sm:h-[400px]"
            role="img"
            aria-label="容量轨迹图；滚轮或加减号缩放，拖动或方向键平移，双击或按 0 恢复全程"
          />
        )}
        {comparisonError ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-xs text-destructive">
            <span>
              对照电池读取失败：{comparisonError instanceof Error ? comparisonError.message : "未知错误"}
            </span>
            <Button variant="ghost" size="xs" onClick={onRetryComparison}>
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : null}
        {note.length > 0 && (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{note.join(" ")}</p>
        )}
      </div>
    </section>
  )
}
