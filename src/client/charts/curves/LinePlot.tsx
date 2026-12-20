import { LineChart, ScatterChart } from "echarts/charts"
import { DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent } from "echarts/components"
import { type ECharts, init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useRef, useState } from "react"
import { bounds, coordinates, drawOverview } from "./overview"
import type { pointLayer } from "./points"
import "./plot.css"
import { count } from "../../ui/format"
import { palette } from "../../ui/theme"

use([CanvasRenderer, LineChart, ScatterChart, GridComponent, TooltipComponent, MarkLineComponent, DataZoomComponent])

export type Point = [number, number | null]
export interface Line {
  id: string
  label: string
  color: string
  unit: string
  points: Point[]
  sampleSD?: ReadonlyMap<number, number | null>
  highlighted?: boolean
  faint?: boolean
  dashed?: boolean
  projected?: boolean
  scatter?: boolean
}

interface PlotProps {
  dark: boolean
  active: boolean
  group?: string
  overview?: boolean
  lines: Line[]
  axis: string
  fractional?: boolean
  min: number
  max: number
  cursor?: number
  reference?: number
  markers?: { x: number; color: string; symbol: string }[]
  onEngine?: (engine: "Canvas" | "WebGL2") => void
  onPick: (x: number, id: string) => void
  onZoom?: (start: number, end: number) => void
}

const number = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 7 })

/** Pick the nearest visible series even when individual symbols are hidden. */
function nearest(chart: ECharts, lines: Line[], x: number, px: number, py: number, overview?: boolean) {
  const axes = overview ? coordinates(chart) : undefined
  let closest = Number.POSITIVE_INFINITY
  let hit: { line: Line; point: Point } | undefined
  for (const [seriesIndex, line] of lines.entries()) {
    if (line.projected) continue
    let lo = 0
    let hi = line.points.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((line.points[mid]?.[0] ?? Infinity) < x) lo = mid + 1
      else hi = mid
    }
    for (const index of [lo, lo - 1]) {
      const p = line.points[index]
      if (!p || p[1] === null) continue
      const pixel = axes ? [axes.x(p[0]), axes.y(p[1])] : chart.convertToPixel({ seriesIndex }, [p[0], p[1]])
      if (!Array.isArray(pixel)) continue
      const [left, top] = pixel
      if (left === undefined || top === undefined) continue
      const d = Math.hypot(left - px, top - py)
      if (d < closest) {
        hit = { line, point: p }
        closest = d
      }
    }
  }
  return hit
}

function positionCursor(plot: ECharts, node: HTMLSpanElement | null, x?: number) {
  if (!node) return
  const left = x === undefined ? NaN : plot.convertToPixel({ xAxisIndex: 0 }, x)
  node.hidden = !Number.isFinite(left) || !plot.containPixel({ gridIndex: 0 }, [left, plot.getHeight() / 2])
  if (!node.hidden) node.style.transform = `translateX(${Math.round(left)}px)`
}

/** Keep navigation and the cursor independent of costly data updates. */
export function LinePlot(props: PlotProps) {
  const { dark, active, group, lines, min, max, cursor, reference, markers, axis, fractional } = props
  const overview = props.overview
  const backdrop = useRef<HTMLCanvasElement>(null)
  const readout = useRef<HTMLSpanElement>(null)
  const element = useRef<HTMLDivElement>(null)
  const keyboard = useRef<HTMLButtonElement>(null)
  const marker = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const dense = active && lines.reduce((n, l) => n + (l.scatter ? l.points.length : 0), 0) >= 4096
  const [layer, setLayer] = useState<ReturnType<typeof pointLayer>>()
  const gpu = dense ? layer : undefined
  const chart = useRef<ECharts | null>(null)
  const current = useRef(props)
  current.current = props
  const zoom = useRef({ start: 0, end: 100 })

  useEffect(() => {
    const target = canvas.current
    if (!dense || !target) return
    let disposed = false
    let points: ReturnType<typeof pointLayer> | undefined
    const fallback = () => {
      setLayer(undefined)
      points?.dispose()
      points = undefined
    }
    target.addEventListener("webglcontextlost", fallback)
    void import("./points")
      .then((module) => {
        if (disposed) return
        points = module.pointLayer(target)
        setLayer(points)
      })
      .catch(() => {
        if (!disposed) fallback()
      })
    return () => {
      disposed = true
      target.removeEventListener("webglcontextlost", fallback)
      fallback()
    }
  }, [dense])
  const onEngine = props.onEngine
  useEffect(() => {
    onEngine?.(gpu ? "WebGL2" : "Canvas")
  }, [gpu, onEngine])

  useEffect(() => {
    if (!active || !element.current) return
    const plot = init(element.current, undefined, { renderer: "canvas" })
    chart.current = plot
    plot.on("rendered", () => positionCursor(plot, marker.current, current.current.cursor))
    const observer = new ResizeObserver(() => {
      const el = element.current
      if (el?.clientWidth && (el.clientWidth !== plot.getWidth() || el.clientHeight !== plot.getHeight())) plot.resize()
    })
    observer.observe(element.current)
    plot.getZr().on("click", ({ offsetX, offsetY }) => {
      const point = [offsetX, offsetY]
      if (!plot.containPixel({ gridIndex: 0 }, point)) return
      const x = plot.convertFromPixel({ xAxisIndex: 0 }, offsetX)
      if (!Number.isFinite(x)) return
      const hit = nearest(plot, current.current.lines, x, offsetX, offsetY, current.current.overview)
      if (hit) current.current.onPick(current.current.overview ? hit.point[0] : x, hit.line.id)
    })
    plot.getZr().on("mousemove", ({ offsetX, offsetY }) => {
      const tip = readout.current
      if (!tip) return
      tip.hidden = true
      if (!plot.containPixel({ gridIndex: 0 }, [offsetX, offsetY])) return
      const x = plot.convertFromPixel({ xAxisIndex: 0 }, offsetX)
      const hit = nearest(plot, current.current.lines, x, offsetX, offsetY, true)
      if (!hit || hit.point[1] === null) return
      tip.textContent = `${hit.line.label} · ${current.current.axis} ${number.format(hit.point[0])} · ${number.format(hit.point[1])} ${hit.line.unit}`
      tip.hidden = false
    })
    plot.getZr().on("globalout", () => {
      if (readout.current) readout.current.hidden = true
    })
    plot.getZr().on("dblclick", () => plot.dispatchAction({ type: "dataZoom", start: 0, end: 100 }))
    plot.on("datazoom", (event) => {
      const { start, end } = ((event as { batch?: { start: number; end: number }[] }).batch?.[0] ?? event) as {
        start: number
        end: number
      }
      if (!Number.isFinite(start) || !Number.isFinite(end)) return
      zoom.current = { start, end }
      const { min, max, onZoom } = current.current
      const span = max - min
      onZoom?.(Math.floor(min + (start * span) / 100), Math.ceil(min + (end * span) / 100) + 1)
    })
    return () => {
      chart.current = null
      observer.disconnect()
      plot.dispose()
    }
  }, [active])

  useEffect(() => {
    const plot = chart.current
    if (!active || !plot) return
    plot.group = group ?? ""
    const color = palette(dark)
    const units = [...new Set(lines.map((line) => line.unit))]
    const guides: (
      | { yAxis: number; lineStyle: { type: string; color: string } }
      | {
          coord: number[]
          symbol: string
          lineStyle: { type: string; color: string }
          itemStyle: { color: string }
          symbolSize: number
        }[]
    )[] = []
    if (reference !== undefined) guides.push({ yAxis: reference, lineStyle: { type: "dashed", color: color.warning } })
    for (const { x, color, symbol } of markers ?? []) {
      const style = { itemStyle: { color }, lineStyle: { type: "dashed", color }, symbolSize: 9 }
      // Set the symbol on the top endpoint only so it will not overlap horizontal labels.
      guides.push([
        { coord: [x, -Infinity], symbol: "none", ...style },
        { coord: [x, Infinity], symbol, ...style },
      ])
    }
    const compact = lines.every((l) => l.points.length <= 5)
    const slider = {
      ...zoom.current,
      xAxisIndex: 0,
      filterMode: "none",
      minValueSpan: fractional ? Math.max(1e-6, (max - min) / 2000) : 1,
      showDetail: false,
    }
    plot.setOption(
      {
        animation: false,
        textStyle: { fontFamily: "inherit", fontSize: 12, color: color.text },
        grid: {
          top: 12,
          right: units.length > 1 ? 46 : 22,
          bottom: compact ? 27 : 46,
          left: 48,
          outerBoundsMode: "auto",
        },
        tooltip: {
          show: !overview,
          trigger: "axis",
          confine: true,
          renderMode: "richText",
          backgroundColor: color.surface,
          borderColor: color.line,
          textStyle: { color: color.text, fontSize: 12 },
          axisPointer: { type: "line", snap: true, lineStyle: { color: color.muted, type: "dashed" } },
          formatter: (items: { data: Point; marker: string; seriesIndex: number }[]) => {
            if (!items[0]) return ""
            const rows = [`${axis}  ${number.format(items[0].data[0])}`]
            for (const item of items.slice(0, 12)) {
              const line = lines[item.seriesIndex]
              if (!line) continue
              const value = item.data[1]
              const name = line.label.replace(/[{}|]/g, " ").slice(0, 42)
              const spread = line.sampleSD?.get(item.data[0])
              const text = value === null ? "—" : number.format(value)
              rows.push(
                `${item.marker} ${name}   ${text}${spread == null ? "" : ` ± ${number.format(spread)}`} ${line.unit}`,
              )
            }
            if (items.length > 12) rows.push(`… 另有 ${count(items.length - 12)} 条曲线`)
            return rows.join("\n")
          },
        },
        xAxis: {
          type: "value",
          min: min === max ? min - 1 : min,
          max: max === min ? max + 1 : max,
          minInterval: fractional ? undefined : 1,
          boundaryGap: false,
          axisLine: { show: true, onZero: false, lineStyle: { color: color.line } },
          axisLabel: {
            color: color.muted,
            fontSize: 11,
            hideOverlap: true,
            formatter: (value: number) =>
              fractional
                ? number.format(value)
                : Number.isInteger(value) && value >= min && value <= max
                  ? count(value)
                  : "",
          },
          splitLine: { show: false },
          axisTick: { show: false },
        },
        yAxis: units.map((unit, index) => ({
          type: "value",
          scale: true,
          position: index === 0 ? "left" : "right",
          splitNumber: 4,
          min:
            reference === undefined
              ? undefined
              : (range: { min: number }) => (range.min > reference ? reference : undefined),
          max:
            reference === undefined
              ? undefined
              : (range: { max: number }) => (range.max < reference ? reference : undefined),
          axisLabel: {
            color: units.length > 1 ? lines[index]?.color : color.muted,
            fontSize: 11,
            hideOverlap: true,
            formatter: (n: number) => `${Number(n.toPrecision(5))}${unit === "%" ? "%" : ""}`,
          },
          splitLine: { show: index === 0, lineStyle: { color: color.line, type: "dashed" } },
        })),
        dataZoom:
          compact || max === min
            ? []
            : [
                { ...slider, type: "inside", zoomOnMouseWheel: "ctrl", moveOnMouseMove: true },
                {
                  ...slider,
                  type: "slider",
                  height: 14,
                  bottom: 5,
                  showDataShadow: false,
                  brushSelect: false,
                  borderColor: color.line,
                  backgroundColor: color.chrome,
                  fillerColor: color.active,
                  handleStyle: { color: color.surface, borderColor: color.accent },
                  handleSize: "115%",
                },
              ],
        series: (overview ? [bounds(lines, min, max)] : lines).map((line, index) => ({
          type: line.scatter && !gpu ? "scatter" : "line",
          large: !!line.scatter,
          largeThreshold: 900,
          progressive: 0,
          name: line.label,
          z: line.highlighted ? 3 : 2,
          data: line.points,
          yAxisIndex: units.indexOf(line.unit),
          showSymbol: !line.projected && !line.scatter && line.points.length < 90,
          symbol: "circle",
          symbolSize: line.highlighted ? 5 : compact ? 7 : 3,
          connectNulls: false,
          clip: true,
          itemStyle: { color: line.color, opacity: line.scatter ? (line.faint ? 0.35 : 0.78) : 1 },
          lineStyle: {
            type: line.dashed ? "dashed" : "solid",
            width: line.scatter ? 0 : line.highlighted ? 3 : line.faint || line.dashed ? 1.2 : 1.8,
            opacity: line.scatter ? 0 : line.faint ? 0.35 : 1,
          },
          emphasis: { focus: "series", disabled: !!line.scatter },
          markLine:
            index === 0 && guides.length
              ? { silent: true, symbol: "none", label: { show: false }, data: guides }
              : undefined,
        })),
      },
      { notMerge: true },
    )
    const target = backdrop.current
    if (!gpu && !target) return
    try {
      gpu?.set(lines, min, max)
      const draw = () => {
        if (gpu) gpu.draw(plot, zoom.current)
        else if (target) drawOverview(target, plot, lines, min, max, zoom.current)
      }
      draw()
      plot.on("datazoom", draw)
      let width = plot.getWidth()
      let height = plot.getHeight()
      const observer = new ResizeObserver(() => {
        if (width === plot.getWidth() && height === plot.getHeight()) return
        width = plot.getWidth()
        height = plot.getHeight()
        draw()
      })
      observer.observe(plot.getDom())
      return () => {
        plot.off("datazoom", draw)
        observer.disconnect()
      }
    } catch {
      setLayer(undefined)
    }
  }, [active, group, lines, dark, min, max, reference, markers, axis, fractional, gpu, overview])
  useEffect(() => {
    if (active && chart.current) positionCursor(chart.current, marker.current, cursor)
  }, [active, cursor])
  return (
    <figure
      className="line-plot"
      onPointerDownCapture={() => keyboard.current?.focus({ preventScroll: true })}
      title="Ctrl + 滚轮或加减号缩放，拖动或方向键平移，双击或 Home 恢复全程"
      aria-label={`按${axis}绘制的${lines.length > 6 ? `${count(lines.length)} 条` : lines.map((line) => line.label).join("、")}曲线，按加减号缩放，方向键平移，Home 恢复全程`}
      data-renderer={gpu ? "webgl2" : "canvas"}
    >
      <button
        type="button"
        ref={keyboard}
        className="plot-keyboard"
        onClick={() => chart.current?.dispatchAction({ type: "dataZoom", start: 0, end: 100 })}
        onKeyDown={(e) => {
          if (
            e.ctrlKey ||
            e.metaKey ||
            e.altKey ||
            !chart.current ||
            !["=", "+", "-", "ArrowLeft", "ArrowRight", "Home", "0"].includes(e.key)
          )
            return
          e.preventDefault()
          const { start, end } = zoom.current
          const span = end - start
          const next =
            e.key === "Home" || e.key === "0"
              ? 100
              : Math.min(100, Math.max(0.05, span * (e.key === "+" || e.key === "=" ? 0.72 : e.key === "-" ? 1.4 : 1)))
          const offset = e.key === "ArrowLeft" ? -0.2 : e.key === "ArrowRight" ? 0.2 : 0
          const left = Math.max(0, Math.min(100 - next, (start + end - next) / 2 + span * offset))
          chart.current.dispatchAction({ type: "dataZoom", start: left, end: left + next })
        }}
      >
        恢复全程 · 加减号缩放 · 方向键平移
      </button>
      {overview && !gpu && <canvas ref={backdrop} className="dense-points" />}
      {dense && <canvas ref={canvas} className="dense-points" hidden={!gpu} />}
      <div ref={element} className="chart-host" />
      {overview && <span className="plot-readout" ref={readout} hidden />}
      <span className="plot-cursor" ref={marker} hidden aria-hidden="true" />
    </figure>
  )
}
