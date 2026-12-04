import type { EChartsCoreOption as EChartsOption } from "echarts/core"
import { GitCompareArrows, Loader2, RotateCw, X } from "lucide-react"
import { useMemo } from "react"
import { Button } from "@/components/ui/button"
import { axisUnit, tooltipStyle, useChartPalette, useEChart } from "./echarts"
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
  selectedNumber,
  onUnitChange,
  onWindowChange,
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
  selectedNumber?: number | null
  onUnitChange: (unit: CapacityUnit) => void
  onWindowChange: (window: TrajectoryWindow) => void
  onSelectCycle: (number: number) => void
  onPickComparison: () => void
  onClearComparison: () => void
  onRetry: () => void
  onRetryComparison: () => void
}) {
  const palette = useChartPalette()
  const rows = battery?.rows ?? []
  const currentRange = useMemo(() => capacityRange(rows), [rows])
  const comparisonRange = useMemo(() => capacityRange(comparison?.rows ?? []), [comparison?.rows])
  const label = battery?.label ?? null
  const currentLabel = finiteNumber(label) && label > 0 ? label : null
  const compareLabel =
    comparison?.label != null && finiteNumber(comparison.label) && comparison.label > 0
      ? comparison.label
      : null
  const points = useMemo(() => capacityPoints(rows, unit, battery?.baseline ?? null), [rows, unit, battery])
  const comparisonPoints = useMemo(
    () => capacityPoints(comparison?.rows ?? [], unit, comparison?.baseline ?? null),
    [comparison, unit],
  )
  const domain = useMemo(
    () =>
      trajectoryDomain(window, {
        early: EARLY_CYCLES,
        last: currentRange.last,
        label,
        compareLast: comparisonRange.last,
        compareLabel: comparison?.label ?? null,
      }),
    [comparison?.label, comparisonRange.last, currentRange.last, label, window],
  )

  const option = useMemo(() => {
    const series: Record<string, unknown>[] = [
      {
        name: battery ? `${battery.sourceName} / ${stripPkl(battery.name)}` : "当前电池",
        type: "line",
        data: points,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 6,
        connectNulls: false,
        lineStyle: { width: 2, color: palette.primary },
        itemStyle: { color: palette.primary },
        emphasis: { focus: "series", scale: 1.8 },
        z: 3,
        markLine: (() => {
          const currentLabel = label != null && label > 0 ? label : null
          const compareLabel = comparison?.label != null && comparison.label > 0 ? comparison.label : null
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
    if (comparison && comparisonPoints.length) {
      series.push({
        name: `${comparison.sourceName} / ${stripPkl(comparison.name)}`,
        type: "line",
        data: comparisonPoints,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 5,
        connectNulls: false,
        lineStyle: { width: 1.7, color: palette.comparison, type: "dashed" },
        itemStyle: { color: palette.comparison },
        emphasis: { focus: "series", scale: 1.8 },
        z: 2,
      })
    }
    if (selectedNumber != null && battery) {
      const row = battery.rows.find((item) => item.number === selectedNumber)
      const value = row ? capacityValue(row.discharge, unit, battery.baseline) : null
      if (value !== null) {
        series.push({
          name: "当前 Cycle",
          type: "scatter",
          data: [[selectedNumber, value]],
          symbolSize: 10,
          itemStyle: { color: palette.primary, borderColor: palette.surface, borderWidth: 2 },
          z: 10,
          tooltip: { show: false },
        })
      }
    }
    const seriesNames = series
      .map((item) => item.name)
      .filter((name): name is string => typeof name === "string" && name !== "当前 Cycle")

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
  }, [battery, comparison, comparisonPoints, domain, label, palette, points, selectedNumber, unit])

  const onClick = (params: { componentType?: string; value?: unknown }) => {
    if (params.componentType === "markLine") return
    const value = params.value
    if (!Array.isArray(value) || !finiteNumber(value[0])) return
    onSelectCycle(value[0])
  }
  const host = useEChart(option, onClick)

  const hasData = points.length > 0 || comparisonPoints.length > 0
  const emptyMessage =
    unit === "relative" && !(finiteNumber(battery?.baseline) && battery.baseline > 0)
      ? "当前电池没有有效放电容量，无法计算相对容量。"
      : "此范围没有详细容量记录。"

  const note: string[] = []
  if (label != null && currentRange.last != null && label > currentRange.last) {
    note.push(
      `当前电池详细曲线到 Cycle ${formatCount(currentRange.last)}；EOL 标签位于 Cycle ${formatCount(label)}，其间没有容量记录。`,
    )
  }
  if (comparison?.label != null && comparisonRange.last != null && comparison.label > comparisonRange.last) {
    note.push(
      `对照电池详细曲线到 Cycle ${formatCount(comparisonRange.last)}；对照 EOL 位于 Cycle ${formatCount(comparison.label)}。`,
    )
  }
  if (comparison && comparison.sourceName !== battery?.sourceName && unit === "relative") {
    note.push("跨来源对比按各自首个有效放电容量归一化，测试条件可能不同。")
  }
  if (battery?.sourceName === "CALB" && currentLabel != null) {
    note.push("CALB 标签使用另一份容量记录与 90% SOH 提取；现有标签文件未记录逐电池生成方式。")
  }

  return (
    <section className="mt-8" aria-labelledby="capacity-trajectory-title">
      <SectionHeader
        id="capacity-trajectory-title"
        title="容量轨迹"
        description="每个点为该 cycle 记录的最大放电容量；点击曲线上的点查看该循环采样。"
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
          <div ref={host} className="h-[360px] w-full sm:h-[400px]" role="img" aria-label="容量轨迹图" />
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
