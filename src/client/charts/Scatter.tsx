import { CustomChart, ScatterChart } from "echarts/charts"
import { DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent } from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useRef } from "react"
import { palette } from "../ui/theme"
import { seriesStyle } from "./series"

use([CustomChart, ScatterChart, DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])

interface Props {
  dark: boolean
  series: { name: string; styleIndex?: number; points: { key: string; name: string; x: number; y: number }[] }[]
  coordinates?: string
  diagonal?: boolean
  tolerance?: number
  ordinal?: boolean
  axis: string
  label: string
  className: string
  onPick: (id: string) => void
}

export default function Scatter({
  dark,
  series,
  axis,
  label,
  className,
  coordinates,
  diagonal = false,
  tolerance,
  ordinal = false,
  onPick,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  useEffect(() => {
    if (!host.current) return
    const chart = init(host.current, undefined, { renderer: "canvas" })
    const observer = new ResizeObserver(() => {
      if (host.current?.clientWidth) chart.resize()
    })
    observer.observe(host.current)
    const colors = palette(dark)
    let low = Infinity,
      high = -Infinity
    for (const run of series)
      for (const point of run.points) {
        low = Math.min(low, point.x, point.y)
        high = Math.max(high, point.x, point.y)
      }
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
      low = 0
      high = 1
    }
    const margin = Math.max((high - low) * 0.09, 10)
    const end = Math.ceil(high + margin)
    const scale = {
      type: "value",
      min: diagonal ? Math.floor(low - margin) : undefined,
      max: diagonal ? end : undefined,
      scale: !diagonal,
      splitNumber: 4,
      axisLabel: { color: colors.muted, hideOverlap: true, fontSize: 11 },
      axisTick: { show: false },
      axisLine: { show: false },
      splitLine: { lineStyle: { color: colors.line, type: "dashed" } },
    }
    chart.setOption({
      animation: false,
      grid: { top: coordinates ? 28 : 10, left: 60, right: 20, bottom: 44 },
      dataZoom: coordinates
        ? [
            { type: "inside", xAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: "ctrl" },
            { type: "inside", yAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: "ctrl" },
          ]
        : undefined,
      xAxis: {
        ...scale,
        ...(ordinal ? { minInterval: 1, min: 0, max: (series[0]?.points.length ?? 0) + 1 } : {}),
        name: axis,
        nameLocation: "middle",
        nameGap: 27,
        nameTextStyle: { color: colors.muted },
      },
      yAxis: coordinates ? { ...scale, name: `${coordinates} 2`, nameTextStyle: { color: colors.muted } } : scale,
      tooltip: {
        trigger: "item",
        confine: true,
        renderMode: "richText",
        backgroundColor: colors.surface,
        borderColor: colors.line,
        textStyle: { color: colors.text, fontSize: 12 },
        formatter: (item: { seriesIndex: number; dataIndex: number }) => {
          const run = series[item.seriesIndex]
          const point = run?.points[item.dataIndex]
          if (!point || !run) return ""
          const values = diagonal
            ? `实际 ${point.x} 圈　预测 ${point.y.toFixed(2)} 圈${point.x > 0 ? `\n相对误差 ${((Math.abs(point.y - point.x) / point.x) * 100).toFixed(2)}%` : ""}`
            : ordinal
              ? `序号 ${point.x}　预测 ${point.y.toFixed(2)} 圈`
              : `${coordinates ?? "PC"} 1 ${point.x.toPrecision(4)}　${coordinates ?? "PC"} 2 ${point.y.toPrecision(4)}`
          return `${run.name}\n${point.name.replace(/[{}|]/g, " ").slice(0, 48)}\n${values}`
        },
      },
      series: [
        ...series.map((run, i) => ({
          type: "scatter",
          name: run.name,
          symbol: seriesStyle(run.styleIndex ?? i, dark).symbol,
          symbolSize: run.points.length > 200 ? 6 : 11,
          data: run.points.map((p) => [p.x, p.y]),
          itemStyle: { color: seriesStyle(run.styleIndex ?? i, dark).color, opacity: 0.82 },
          markLine:
            !diagonal || i
              ? undefined
              : {
                  silent: true,
                  symbol: "none",
                  label: { show: false },
                  lineStyle: { type: "dashed", color: colors.muted },
                  data: [[{ coord: [scale.min, scale.min] }, { coord: [scale.max, scale.max] }]],
                },
        })),
        ...(diagonal && tolerance !== undefined && scale.max !== undefined
          ? [
              {
                type: "custom",
                clip: true,
                silent: true,
                z: 0,
                data: [[0, 0]],
                renderItem: (_: unknown, api: { coord: (v: number[]) => number[] }) => {
                  return {
                    type: "polygon",
                    shape: {
                      points: [
                        [0, 0],
                        [end, end * (1 - tolerance)],
                        [end, end],
                        [end / (1 + tolerance), end],
                      ].map((p) => api.coord(p)),
                    },
                    style: { fill: colors.muted, opacity: 0.15 },
                  }
                },
              },
            ]
          : []),
      ],
    })
    chart.on("click", (item) => {
      const point = series[item.seriesIndex ?? 0]?.points[item.dataIndex]
      if (point) pick.current(point.key)
    })
    return () => {
      observer.disconnect()
      chart.dispose()
    }
  }, [dark, series, diagonal, tolerance, axis, ordinal, coordinates])
  return <div className={className} role="img" aria-label={label} ref={host} />
}
