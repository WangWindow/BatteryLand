import type { EChartsCoreOption as EChartsOption } from "echarts/core"
import { Maximize2 } from "lucide-react"
import { useMemo } from "react"
import type { CycleSample } from "@/api/client"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { multiCycleColor, tooltipStyle, useChartPalette, useZoomableEChart } from "./echarts"
import type { CycleSignal } from "./model"
import { finiteNumber, formatValue, hasMinuteData, samplePoints } from "./model"

export type MultiCycleRecord = {
  number: number
  index: number
  sample: CycleSample | null
  error: string | null
}

type LineSeries = {
  name: string
  color: string
  points: [number, number][]
  dash?: boolean
  width?: number
  opacity?: number
}

function niceBound(value: number, direction: "min" | "max"): number {
  if (!Number.isFinite(value) || value === 0) return 0
  const step = 10 ** Math.floor(Math.log10(Math.abs(value)))
  return direction === "min" ? Math.floor(value / step) * step : Math.ceil(value / step) * step
}

function tooltipText(raw: unknown, xUnit: "min" | "sample", unit: string, digits: number): string {
  const params = (Array.isArray(raw) ? raw : [raw]) as {
    axisValue?: unknown
    value?: unknown
    seriesName?: string
  }[]
  if (!params.length) return ""
  const first = params[0]
  const point = Array.isArray(first.value) ? first.value : null
  const x = point ? point[0] : first.axisValue
  if (!finiteNumber(x)) return ""
  const lines = [`${formatValue(x, 1)} ${xUnit === "min" ? "分钟" : "采样点"}`]
  for (const entry of params) {
    const value = Array.isArray(entry.value) ? entry.value[1] : null
    if (!finiteNumber(value)) continue
    lines.push(`${entry.seriesName ?? ""}  ${formatValue(value, digits)} ${unit}`)
  }
  return lines.join("\n")
}

function CycleLineChart({
  title,
  unit,
  series,
  xUnit,
  tooltipMode,
  digits,
  zeroLine = false,
  nonnegative = false,
  accent,
  className,
  zoomKey,
}: {
  title: string
  unit: string
  series: LineSeries[]
  xUnit: "min" | "sample"
  tooltipMode: "item" | "axis"
  digits: number
  zeroLine?: boolean
  nonnegative?: boolean
  accent?: string
  className?: string
  zoomKey: string
}) {
  const palette = useChartPalette()
  const option = useMemo(() => {
    const markLine =
      zeroLine && series.length
        ? {
            silent: true,
            symbol: ["none", "none"],
            lineStyle: { color: palette.border, width: 1 },
            label: { show: false },
            data: [{ yAxis: 0 }],
          }
        : undefined
    return {
      animation: false,
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
      },
      grid: { left: 48, right: 14, top: 12, bottom: 32 },
      tooltip: {
        trigger: tooltipMode,
        ...tooltipStyle(palette),
        axisPointer:
          tooltipMode === "axis"
            ? { type: "line", lineStyle: { color: palette.muted, opacity: 0.45 } }
            : undefined,
        formatter: (raw: unknown) => tooltipText(raw, xUnit, unit, digits),
      },
      xAxis: {
        type: "value",
        min: 0,
        name: xUnit === "min" ? "分钟" : "采样点",
        nameLocation: "middle",
        nameGap: 22,
        nameTextStyle: { color: palette.muted, fontSize: 10 },
        axisLabel: { color: palette.muted, fontSize: 10, hideOverlap: true },
        axisLine: { lineStyle: { color: palette.border } },
        axisTick: { show: false },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: unit,
        nameTextStyle: { color: palette.muted, fontSize: 10, align: "right" },
        min: nonnegative
          ? 0
          : zeroLine
            ? (value: { min: number }) => Math.min(0, niceBound(value.min, "min"))
            : undefined,
        max: zeroLine ? (value: { max: number }) => Math.max(0, niceBound(value.max, "max")) : undefined,
        scale: !nonnegative,
        axisLabel: {
          color: palette.muted,
          fontSize: 10,
          formatter: (value: number) => formatValue(value, digits),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.border, opacity: 0.5 } },
      },
      series: series.map((item, index) => ({
        name: item.name,
        type: "line",
        data: item.points,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 4,
        connectNulls: false,
        sampling: item.points.length > 2000 ? "lttb" : undefined,
        lineStyle: {
          color: item.color,
          width: item.width ?? 1.5,
          type: item.dash ? "dashed" : "solid",
          opacity: item.opacity ?? 1,
        },
        itemStyle: { color: item.color, opacity: item.opacity ?? 1 },
        emphasis: { focus: "series" },
        z: 3,
        markLine: index === 0 ? markLine : undefined,
      })),
    } as EChartsOption
  }, [digits, nonnegative, palette, series, tooltipMode, unit, xUnit, zeroLine])
  const chart = useZoomableEChart(option, { resetKey: zoomKey })
  const empty = series.every((item) => item.points.length < 2)
  return (
    <div className={cn("min-w-0 rounded-lg border border-border bg-card", className)}>
      <div className="flex items-center gap-1.5 px-3 pt-2.5 text-xs font-medium">
        <span
          className="size-1.5 rounded-full"
          style={{ backgroundColor: accent ?? palette.primary }}
          aria-hidden="true"
        />
        <span>{title}</span>
        <span className="font-normal text-muted-foreground">{unit}</span>
        {chart.zoomed && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto"
            onClick={chart.reset}
            title="双击图表或按 0 也可以恢复全程"
            aria-label={`恢复${title}曲线全程`}
          >
            <Maximize2 aria-hidden="true" />
          </Button>
        )}
      </div>
      {empty ? (
        <div className="flex h-[210px] items-center justify-center px-4 text-center text-xs text-muted-foreground">
          暂无曲线数据
        </div>
      ) : (
        <div
          ref={chart.host}
          className="h-[220px] w-full rounded-md focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          role="img"
          aria-label={`${title}曲线；滚轮或加减号缩放，拖动或方向键平移，双击或按 0 恢复全程`}
        />
      )}
    </div>
  )
}

export function CycleCharts({
  mode,
  records,
  signal,
  current,
  reference,
  referencePending,
}: {
  mode: "multi" | "single"
  records: MultiCycleRecord[]
  signal: CycleSignal
  current: CycleSample | null
  reference: CycleSample | null
  referencePending: boolean
}) {
  const palette = useChartPalette()
  const useSampleNumbers =
    mode === "single" &&
    Boolean(reference) &&
    (current?.time_unit !== "min" || reference?.time_unit !== "min")
  const xUnit: "min" | "sample" =
    mode === "single" && (useSampleNumbers || current?.time_unit !== "min") ? "sample" : "min"
  const capacityField = signal === "charge" ? 3 : 4
  const capacityLabel = signal === "charge" ? "充电容量" : "放电容量"

  if (mode === "multi") {
    const drawable = records.filter(
      (record) =>
        record.sample &&
        hasMinuteData(record.sample) &&
        [1, 2, capacityField].some(
          (field) => samplePoints(record.sample, field as 1 | 2 | 3 | 4).length >= 2,
        ),
    )
    const colors = new Map<number, string>()
    const first = records[0]?.number
    const last = records.at(-1)?.number
    records.forEach((record) => {
      const span = first != null && last != null ? last - first : 0
      const position = span > 0 && first != null ? (record.number - first) / span : 0.5
      colors.set(record.index, multiCycleColor(position, palette))
    })
    const series = (field: 1 | 2 | 3 | 4) =>
      drawable
        .map((record) => ({
          name: `Cycle ${record.number}`,
          color: colors.get(record.index) ?? palette.primary,
          points: samplePoints(record.sample, field),
          width: 1.15,
          opacity: 0.55,
        }))
        .filter((item) => item.points.length >= 2)
    return (
      <div className="grid gap-3 lg:grid-cols-3">
        <CycleLineChart
          title="电压"
          unit="V"
          series={series(1)}
          xUnit="min"
          tooltipMode="item"
          digits={3}
          accent={palette.primary}
          zoomKey={`multi|voltage|${signal}|${records.length}`}
        />
        <CycleLineChart
          title="电流"
          unit="A"
          series={series(2)}
          xUnit="min"
          tooltipMode="item"
          digits={3}
          zeroLine
          accent={palette.comparison}
          zoomKey={`multi|current|${signal}|${records.length}`}
        />
        <CycleLineChart
          title={capacityLabel}
          unit="Ah"
          series={series(capacityField)}
          xUnit="min"
          tooltipMode="item"
          digits={4}
          nonnegative
          accent={palette.purple}
          zoomKey={`multi|capacity|${signal}|${records.length}|${capacityField}`}
        />
      </div>
    )
  }

  const currentPoints = (field: 1 | 2 | 3 | 4) => samplePoints(current, field, useSampleNumbers)
  const referencePoints = (field: 1 | 2 | 3 | 4) => samplePoints(reference, field, useSampleNumbers)
  const series = (field: 1 | 2 | 3 | 4, color: string, label: string): LineSeries[] => [
    {
      name: `当前 Cycle ${current?.number ?? "—"} · ${label}`,
      color,
      points: currentPoints(field),
      width: 2,
    },
    ...(reference
      ? [
          {
            name: `对照 Cycle ${reference.number} · ${label}`,
            color,
            points: referencePoints(field),
            width: 1.7,
            dash: true,
          } satisfies LineSeries,
        ]
      : []),
  ]
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <CycleLineChart
        title="电压"
        unit="V"
        series={series(1, palette.primary, "电压")}
        xUnit={xUnit}
        tooltipMode="axis"
        digits={3}
        accent={palette.primary}
        zoomKey={`single|voltage|${current?.number}|${reference?.number}|${xUnit}`}
      />
      <CycleLineChart
        title="电流"
        unit="A"
        series={series(2, palette.comparison, "电流")}
        xUnit={xUnit}
        tooltipMode="axis"
        digits={3}
        zeroLine
        accent={palette.comparison}
        zoomKey={`single|current|${current?.number}|${reference?.number}|${xUnit}`}
      />
      <CycleLineChart
        title="充放电容量"
        unit="Ah"
        series={[...series(3, palette.purple, "充电容量"), ...series(4, palette.green, "放电容量")]}
        xUnit={xUnit}
        tooltipMode="axis"
        digits={4}
        nonnegative
        accent={palette.purple}
        zoomKey={`single|capacity|${current?.number}|${reference?.number}|${xUnit}`}
      />
      <p className="text-xs text-muted-foreground lg:col-span-3">
        {referencePending && (
          <span className="mr-2 inline-flex items-center gap-1">
            <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
            正在读取对照 Cycle…
          </span>
        )}
        容量图中紫色为充电、绿色为放电；虚线为对照 Cycle。图表支持滚轮缩放横轴、拖动平移、双击恢复全程。
      </p>
    </div>
  )
}
