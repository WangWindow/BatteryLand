import type { ECharts } from "echarts"
import { BarChart, BoxplotChart, LineChart, ScatterChart } from "echarts/charts"
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useRef } from "react"
import type { Chart } from "../api/types"
import { useTheme } from "../app/theme"

use([
  BarChart,
  BoxplotChart,
  LineChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
])

export type ViewChart = Omit<Chart, "kind" | "series"> & {
  kind: Chart["kind"] | "boxplot"
  horizontal?: boolean
  legendRight?: boolean
  staticLegendTopRight?: boolean
  pointSize?: number
  categories?: string[]
  overlapBars?: boolean
  series: (Chart["series"][number] & {
    box?: [number, number, number, number, number]
    color?: string
  })[]
}

function axisSummary(axis: ViewChart["x_axis"]): string {
  const label = axis.label.trim()
  if (!label) return ""
  return axis.unit ? `${label} (${axis.unit})` : label
}

export function ChartView({ chart }: { chart: ViewChart }) {
  const host = useRef<HTMLDivElement>(null)
  const { colorMode } = useTheme()
  useEffect(() => {
    if (!host.current) return
    const isDark = colorMode === "night" || colorMode === "dark"
    const styles = getComputedStyle(host.current)
    const textColor = styles.getPropertyValue("--muted-foreground").trim() || (isDark ? "#9198a1" : "#59636e")
    const borderColor = styles.getPropertyValue("--border").trim() || (isDark ? "#3d444d" : "#d1d9e0")
    const surfaceColor = styles.getPropertyValue("--background").trim() || (isDark ? "#0d1117" : "#fff")
    const instance: ECharts | undefined = init(host.current, undefined, { renderer: "canvas" })
    const resize = () => instance?.resize()
    const isBoxplot = chart.kind === "boxplot"
    const category = chart.x_axis.value_type === "category"
    const categories =
      chart.categories ??
      (category
        ? [...new Set(chart.series.flatMap((entry) => entry.points.map((point) => String(point.x))))]
        : [])
    const boxCategories = isBoxplot ? chart.series.map((item) => item.label) : []
    const series = isBoxplot
      ? [
          {
            name: chart.title,
            type: "boxplot",
            data: chart.series.map((item) => item.box),
          },
        ]
      : chart.series.map((item) => ({
          name: item.label,
          type: chart.kind === "scatter" ? "scatter" : chart.kind,
          data:
            category && chart.horizontal
              ? categories.map((value) => item.points.find((point) => String(point.x) === value)?.y ?? null)
              : category
                ? categories.map((value) => item.points.find((point) => String(point.x) === value)?.y ?? null)
                : item.points.map((point) => [point.x, point.y]),
          showSymbol: chart.kind !== "line" || item.points.length < 100,
          symbolSize: chart.kind === "scatter" ? (chart.pointSize ?? 7) : 5,
          itemStyle: item.color ? { color: item.color } : undefined,
          barGap: chart.overlapBars ? "-100%" : undefined,
          connectNulls: false,
          emphasis: { focus: "series" },
        }))
    instance.setOption({
      animation: false,
      color: ["#0969da", "#1a7f37", "#8250df", "#bc4c00", "#bf3989", "#0a7f83"],
      textStyle: { color: textColor },
      tooltip: {
        trigger: chart.kind === "scatter" ? "item" : "axis",
        backgroundColor: surfaceColor,
        borderColor,
        textStyle: { color: textColor },
      },
      legend: chart.staticLegendTopRight
        ? { show: false }
        : chart.legendRight
          ? {
              type: "scroll",
              top: 34,
              right: 8,
              orient: "vertical",
              itemWidth: 8,
              itemHeight: 8,
              itemGap: 9,
              textStyle: { color: textColor, fontSize: 12 },
            }
          : { type: "scroll", bottom: 0, textStyle: { color: textColor } },
      grid: {
        left: chart.horizontal ? 8 : 70,
        right: chart.legendRight ? 150 : 24,
        top: 28,
        bottom: 66,
        containLabel: chart.horizontal,
      },
      xAxis: {
        type: isBoxplot ? "category" : chart.horizontal ? "value" : category ? "category" : "value",
        name: chart.horizontal ? chart.y_axis.label : chart.x_axis.label,
        nameLocation: "middle",
        nameGap: 38,
        data: isBoxplot ? boxCategories : category && !chart.horizontal ? categories : undefined,
        axisLabel: { color: textColor, hideOverlap: true },
        nameTextStyle: { color: textColor },
        axisLine: { lineStyle: { color: borderColor } },
        splitLine: { show: !category },
      },
      yAxis: {
        type: chart.horizontal ? "category" : "value",
        name: chart.horizontal
          ? chart.x_axis.label
          : chart.y_axis.unit
            ? `${chart.y_axis.label} (${chart.y_axis.unit})`
            : chart.y_axis.label,
        nameLocation: chart.horizontal ? "end" : "middle",
        nameRotate: chart.horizontal ? 0 : 90,
        nameGap: chart.horizontal ? 15 : 42,
        data: chart.horizontal ? categories : undefined,
        inverse: chart.horizontal,
        axisLabel: { color: textColor },
        nameTextStyle: { color: textColor },
        axisLine: { lineStyle: { color: borderColor } },
        splitLine: { lineStyle: { color: borderColor } },
      },
      series,
    })
    window.addEventListener("resize", resize)
    return () => {
      window.removeEventListener("resize", resize)
      instance?.dispose()
    }
  }, [chart, colorMode])
  const subtitle = [axisSummary(chart.x_axis), axisSummary(chart.y_axis)].filter(Boolean).join(" · ")
  const seriesLabels = chart.series.map((series) => series.label).filter(Boolean)
  const legendLabel = seriesLabels.length === 1 ? seriesLabels[0] : seriesLabels.join(" / ") || chart.title
  return (
    <section className="min-w-0">
      <header className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-sm leading-snug font-semibold text-foreground">{chart.title}</h3>
          {subtitle && <p className="mt-0.5 text-xs break-words text-muted-foreground">{subtitle}</p>}
        </div>
        {chart.staticLegendTopRight && (
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
            aria-hidden="true"
          >
            <span className="size-2.5 rounded-[3px] bg-chart-1" />
            <span className="max-w-52 truncate">{legendLabel}</span>
          </span>
        )}
      </header>
      {chart.warnings.length > 0 && (
        <ul className="mb-3 flex list-disc flex-col gap-1 rounded-md border border-warning/30 bg-warning/10 py-2 pr-3 pl-7 text-xs text-warning">
          {chart.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <div
        ref={host}
        className="h-[360px] w-full min-w-0"
        style={
          chart.horizontal ? { height: Math.max(360, chart.series[0].points.length * 34 + 100) } : undefined
        }
        role="img"
        aria-label={chart.title}
      />
    </section>
  )
}
