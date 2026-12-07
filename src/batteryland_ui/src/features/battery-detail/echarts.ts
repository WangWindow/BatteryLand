import { LineChart, ScatterChart } from "echarts/charts"
import {
  DataZoomInsideComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components"
import { type ECElementEvent, type ECharts, type EChartsCoreOption, init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTheme } from "@/app/theme"
import type { CapacityUnit } from "./model"
import {
  FULL_ZOOM,
  isZoomed,
  KEY_PAN_FRACTION,
  KEY_ZOOM_FACTOR,
  normalizeZoom,
  panZoom,
  resetZoom,
  type ZoomRange,
  zoomRange,
} from "./zoom"

use([
  LineChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  MarkLineComponent,
  DataZoomInsideComponent,
  CanvasRenderer,
])

export type ChartPalette = {
  primary: string
  comparison: string
  purple: string
  green: string
  pink: string
  success: string
  warning: string
  destructive: string
  foreground: string
  muted: string
  border: string
  surface: string
}

const fallback: ChartPalette = {
  primary: "#0969da",
  comparison: "#bc4c00",
  purple: "#8250df",
  green: "#1a7f37",
  pink: "#bf3989",
  success: "#1a7f37",
  warning: "#9a6700",
  destructive: "#cf222e",
  foreground: "#1f2328",
  muted: "#59636e",
  border: "#d1d9e0",
  surface: "#ffffff",
}

const darkFallback: ChartPalette = {
  primary: "#4493f8",
  comparison: "#db6d28",
  purple: "#a371f7",
  green: "#3fb950",
  pink: "#db61a2",
  success: "#3fb950",
  warning: "#d29922",
  destructive: "#f85149",
  foreground: "#f0f6fc",
  muted: "#9198a1",
  border: "#3d444d",
  surface: "#151b23",
}

function token(styles: CSSStyleDeclaration, name: string, value: string): string {
  return styles.getPropertyValue(name).trim() || value
}

/** Resolve design tokens for canvas charts; the palette follows light/dark mode. */
export function useChartPalette(): ChartPalette {
  const { resolvedMode } = useTheme()
  return useMemo(() => {
    const defaults = resolvedMode === "dark" ? darkFallback : fallback
    if (typeof window === "undefined") return defaults
    const styles = getComputedStyle(document.documentElement)
    return {
      primary: token(styles, "--chart-1", defaults.primary),
      comparison: token(styles, "--chart-4", defaults.comparison),
      purple: token(styles, "--chart-3", defaults.purple),
      green: token(styles, "--chart-2", defaults.green),
      pink: token(styles, "--chart-5", defaults.pink),
      success: token(styles, "--success", defaults.success),
      warning: token(styles, "--warning", defaults.warning),
      destructive: token(styles, "--destructive", defaults.destructive),
      foreground: token(styles, "--foreground", defaults.foreground),
      muted: token(styles, "--muted-foreground", defaults.muted),
      border: token(styles, "--border", defaults.border),
      surface: token(styles, "--card", defaults.surface),
    }
  }, [resolvedMode])
}

export function axisUnit(unit: CapacityUnit): string {
  return unit === "relative" ? "相对容量 (%)" : "放电容量 (Ah)"
}

export function interpolateHex(from: string, to: string, fraction: number): string {
  const parse = (color: string): [number, number, number] | null => {
    const match = /^#([0-9a-f]{6})$/i.exec(color.trim())
    if (!match) return null
    const value = Number.parseInt(match[1], 16)
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  }
  const start = parse(from)
  const end = parse(to)
  if (!start || !end) return from
  const channels = start.map((channel, index) =>
    Math.round(channel * (1 - fraction) + end[index] * fraction)
      .toString(16)
      .padStart(2, "0"),
  )
  return `#${channels.join("")}`
}

/** Colour ramp for overlaid cycles: low cycles blue, middle purple, high cycles red. */
export function multiCycleColor(position: number, palette: ChartPalette): string {
  const clamped = Math.max(0, Math.min(1, position))
  return clamped <= 0.5
    ? interpolateHex(palette.primary, palette.purple, clamped * 2)
    : interpolateHex(palette.purple, palette.pink, (clamped - 0.5) * 2)
}

export function tooltipStyle(palette: ChartPalette) {
  return {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderWidth: 1,
    padding: [8, 10] as [number, number],
    textStyle: { color: palette.foreground, fontSize: 12 },
    // Follow the pointer at once; a fading tooltip reads as flicker on a dense curve.
    transitionDuration: 0,
    extraCssText: "box-shadow: 0 6px 20px rgb(0 0 0 / 0.12); border-radius: 8px; white-space: pre-wrap;",
  }
}

/** Wheel/drag zoom on the horizontal axis, without touching the value axis. */
export const dataZoomInside = [
  {
    type: "inside" as const,
    xAxisIndex: 0,
    filterMode: "none" as const,
    zoomOnMouseWheel: true,
    moveOnMouseMove: true,
    moveOnMouseWheel: false,
    throttle: 50,
  },
]

export type ChartZoomController = {
  host: (element: HTMLDivElement | null) => void
  zoomed: boolean
  reset: () => void
  zoomIn: () => void
  zoomOut: () => void
  setSeriesData: (id: string, data: unknown) => void
}

function useChartHost(onClick?: (params: ECElementEvent) => void) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const instance = useRef<ECharts | null>(null)
  const clickRef = useRef(onClick)
  clickRef.current = onClick

  useEffect(() => {
    const element = host
    if (!element) return
    const chart = init(element, undefined, { renderer: "canvas" })
    instance.current = chart
    const handleClick = (params: ECElementEvent) => clickRef.current?.(params)
    chart.on("click", handleClick)
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => chart.resize())
    observer?.observe(element)
    const handleResize = () => chart.resize()
    window.addEventListener("resize", handleResize)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", handleResize)
      chart.off("click", handleClick)
      chart.dispose()
      instance.current = null
    }
  }, [host])

  return { host, setHost, instance }
}

export function useEChart(
  option: EChartsCoreOption,
  onClick?: (params: ECElementEvent) => void,
): (element: HTMLDivElement | null) => void {
  const { host, setHost, instance } = useChartHost(onClick)
  useEffect(() => {
    if (!host) return
    // Replace only the series; axes, legend and tooltip stay stable between
    // option rebuilds. This is cheaper than a full notMerge update.
    instance.current?.setOption(option, { replaceMerge: ["series"] })
  }, [host, instance, option])
  return setHost
}

/**
 * Like `useEChart`, but the horizontal axis supports wheel zoom, drag panning,
 * double-click reset and keyboard control. The zoom itself is owned by ECharts,
 * so a gesture does not rebuild the React option. `resetKey` starts a new full
 * range when the underlying series changes (unit, window, cycle).
 */
export function useZoomableEChart(
  option: EChartsCoreOption,
  {
    onClick,
    onZoomRange,
    resetKey,
  }: {
    onClick?: (params: ECElementEvent) => void
    onZoomRange?: (range: ZoomRange) => void
    resetKey?: string
  } = {},
): ChartZoomController {
  const { host, setHost, instance } = useChartHost(onClick)
  const effectiveOption = useMemo<EChartsCoreOption>(
    () => ({ ...option, dataZoom: dataZoomInside }),
    [option],
  )
  const [zoomed, setZoomed] = useState(false)
  const rangeRef = useRef<ZoomRange>({ ...FULL_ZOOM })
  const resetKeyRef = useRef(resetKey)
  const zoomRangeRef = useRef(onZoomRange)
  zoomRangeRef.current = onZoomRange

  const publish = useCallback((next: ZoomRange) => {
    rangeRef.current = next
    setZoomed(isZoomed(next))
    zoomRangeRef.current?.(next)
  }, [])

  const apply = useCallback(
    (range: ZoomRange) => {
      const normalized = normalizeZoom(range)
      publish(normalized)
      instance.current?.dispatchAction({
        type: "dataZoom",
        start: normalized.start,
        end: normalized.end,
      })
    },
    [instance, publish],
  )

  const reset = useCallback(() => apply(resetZoom()), [apply])
  const zoomIn = useCallback(() => apply(zoomRange(rangeRef.current, KEY_ZOOM_FACTOR)), [apply])
  const zoomOut = useCallback(() => apply(zoomRange(rangeRef.current, 1 / KEY_ZOOM_FACTOR)), [apply])
  const setSeriesData = useCallback(
    (id: string, data: unknown) => {
      instance.current?.setOption({ series: [{ id, data }] })
    },
    [instance],
  )

  // Apply the option and carry the current window across option rebuilds.
  useEffect(() => {
    if (!host) return
    const chart = instance.current
    if (!chart) return
    const range = rangeRef.current
    chart.setOption(effectiveOption, { replaceMerge: ["series"] })
    if (isZoomed(range)) {
      chart.dispatchAction({ type: "dataZoom", start: range.start, end: range.end })
    }
  }, [host, instance, effectiveOption])

  // A new series starts at the full range instead of inheriting an old window.
  useEffect(() => {
    if (resetKeyRef.current === resetKey) return
    resetKeyRef.current = resetKey
    rangeRef.current = { ...FULL_ZOOM }
    setZoomed(false)
    zoomRangeRef.current?.({ ...FULL_ZOOM })
    instance.current?.dispatchAction({ type: "dataZoom", start: 0, end: 100 })
  }, [instance, resetKey])

  useEffect(() => {
    const chart = instance.current
    const element = host
    if (!chart || !element) return
    const sync = () => {
      const current = chart.getOption() as {
        dataZoom?: { start?: number; end?: number }[]
      }
      const zoom = current.dataZoom?.[0]
      const range = normalizeZoom({
        start: typeof zoom?.start === "number" ? zoom.start : 0,
        end: typeof zoom?.end === "number" ? zoom.end : 100,
      })
      publish(range)
    }
    const zr = chart.getZr()
    const handleDoubleClick = () => reset()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "+" || event.key === "=") {
        event.preventDefault()
        zoomIn()
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault()
        zoomOut()
      } else if (event.key === "ArrowLeft") {
        event.preventDefault()
        apply(panZoom(rangeRef.current, -KEY_PAN_FRACTION))
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        apply(panZoom(rangeRef.current, KEY_PAN_FRACTION))
      } else if (event.key === "0" || event.key === "Home") {
        event.preventDefault()
        reset()
      }
    }
    element.tabIndex = 0
    element.setAttribute("aria-keyshortcuts", "+ - ArrowLeft ArrowRight 0 Home")
    element.addEventListener("keydown", handleKeyDown)
    chart.on("dataZoom", sync)
    zr.on("dblclick", handleDoubleClick)
    return () => {
      element.removeEventListener("keydown", handleKeyDown)
      chart.off("dataZoom", sync)
      zr.off("dblclick", handleDoubleClick)
    }
  }, [apply, host, instance, publish, reset, zoomIn, zoomOut])

  return { host: setHost, zoomed, reset, zoomIn, zoomOut, setSeriesData }
}
