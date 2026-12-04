import { LineChart, ScatterChart } from "echarts/charts"
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from "echarts/components"
import { type ECElementEvent, type ECharts, type EChartsCoreOption, init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTheme } from "@/app/theme"
import type { CapacityUnit } from "./model"

use([
  LineChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  MarkLineComponent,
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
    extraCssText: "box-shadow: 0 6px 20px rgb(0 0 0 / 0.12); border-radius: 8px; white-space: pre-wrap;",
  }
}

export function useEChart(
  option: EChartsCoreOption,
  onClick?: (params: ECElementEvent) => void,
): (element: HTMLDivElement | null) => void {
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

  useEffect(() => {
    if (!host) return
    instance.current?.setOption(option, true)
  }, [host, option])

  return setHost
}
