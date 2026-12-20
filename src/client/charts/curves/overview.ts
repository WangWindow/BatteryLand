import type { ECharts } from "echarts/core"
import type { Line, Point } from "./LinePlot"

/** One invisible series sets the axis extents instead of creating thousands of chart series. */
export function bounds(lines: Line[], min: number, max: number): Line {
  let low = Infinity
  let high = -Infinity
  for (const line of lines) {
    for (const [, value] of line.points) {
      if (value === null) continue
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
  }
  return {
    id: "",
    unit: lines[0]?.unit ?? "",
    label: "",
    color: "transparent",
    points: [
      [min, low],
      [max, high],
    ],
  }
}

/** All overview traces share linear axes. Reuse the transforms for hit testing and drawing. */
export function coordinates(plot: ECharts) {
  const x = (value: number) => plot.convertToPixel({ xAxisIndex: 0 }, value)
  const y = (value: number) => plot.convertToPixel({ yAxisIndex: 0 }, value)
  const x0 = x(0)
  const y0 = y(0)
  const dx = x(1) - x0
  const dy = y(1) - y0
  return { x: (v: number) => x0 + dx * v, y: (v: number) => y0 + dy * v }
}

export function drawOverview(
  canvas: HTMLCanvasElement,
  plot: ECharts,
  lines: Line[],
  min: number,
  max: number,
  zoom: { start: number; end: number },
) {
  const ctx = canvas.getContext("2d")
  if (!ctx || !plot.getWidth() || !plot.getHeight()) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  const width = plot.getWidth()
  const height = plot.getHeight()
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  ctx.scale(ratio, ratio)
  const { x, y } = coordinates(plot)
  const left = x(min + ((max - min) * zoom.start) / 100)
  const right = x(min + ((max - min) * zoom.end) / 100)
  ctx.beginPath()
  ctx.rect(left, 0, right - left, height)
  ctx.clip()
  for (const line of lines) {
    ctx.globalAlpha = line.highlighted ? 1 : 0.24
    ctx.strokeStyle = ctx.fillStyle = line.color
    ctx.lineWidth = line.highlighted ? 3 : 1
    ctx.setLineDash(line.dashed ? [4, 3] : [])
    ctx.beginPath()
    let previous: Point | undefined
    for (const point of line.points) {
      const [cycle, value] = point
      if (value === null) {
        previous = undefined
        continue
      }
      if (line.scatter || line.points.length === 1) {
        const size = line.highlighted ? 5 : 2
        ctx.fillRect(x(cycle) - size / 2, y(value) - size / 2, size, size)
      } else if (previous) ctx.lineTo(x(cycle), y(value))
      else ctx.moveTo(x(cycle), y(value))
      previous = point
    }
    ctx.stroke()
  }
}
