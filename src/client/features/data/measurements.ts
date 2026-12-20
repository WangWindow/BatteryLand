import type { Channel } from "../../../contracts/compute/signals"
import type { IndexedFile } from "../../../contracts/http/data"
import type { CellPreview, Cycle, SignalWindow } from "../../../contracts/http/signals"
import type { Point } from "../../charts/curves/LinePlot"
import { sohBaseline } from "./soh"

export interface CurveFile extends IndexedFile {
  sourceId: string
  scannedAt: number
  expected?: string
}

export interface CycleTarget {
  id: string
  index: number
}

export interface Cell {
  file: CurveFile
  label: string
  color: string
  preview: CellPreview
  baseline: number | null
}

export const measures = {
  timeS: { name: "时间", unit: "s" },
  voltageV: { name: "电压", unit: "V" },
  currentA: { name: "电流", unit: "A" },
  chargeAh: { name: "充电容量", unit: "Ah" },
  dischargeAh: { name: "放电容量", unit: "Ah" },
  temperatureC: { name: "温度", unit: "°C" },
} satisfies Record<Channel, { name: string; unit: string }>

export const metrics = {
  soh: "SOH",
  retention: "相对初值",
  dischargeAh: "放电容量",
  chargeAh: "充电容量",
}
export type Metric = keyof typeof metrics

export function cellColor(index: number, dark: boolean) {
  const colors = dark
    ? ["#73baff", "#ffaf61", "#51d5ba", "#cd9aff", "#ff858a", "#c9d666"]
    : ["#166cbe", "#bc540c", "#00816a", "#8054bf", "#c2325a", "#747b00"]
  return colors[index % colors.length] ?? ""
}

export function rates(values: number[]) {
  return values.length ? values.map((n) => `${n} C`).join(" → ") : "未记录"
}

export function quantity(value: number | null | undefined, unit: string, digits = 4) {
  return value == null ? "—" : `${Number(value.toFixed(digits))} ${unit}`
}

export function retention(cycle: Cycle, baseline: number | null | undefined) {
  return baseline && cycle.dischargeAh !== null ? (cycle.dischargeAh * 100) / baseline : null
}

/** All compared traces share one axis. A reset in any trace makes elapsed time ambiguous. */
export function hasElapsedTime(row: SignalWindow) {
  const times = row.values.timeS
  return (
    times.length === row.samples.length &&
    times.length > 1 &&
    times.every((v, i) => v !== null && (i === 0 || v >= (times[i - 1] ?? Infinity))) &&
    (times.at(-1) ?? 0) > (times[0] ?? 0)
  )
}

export function signalAxis(row: SignalWindow, timed: boolean) {
  if (!timed) return row.samples
  const origin = row.values.timeS[0] ?? 0
  return row.values.timeS.map((t) => ((t ?? origin) - origin) / 60)
}

export function ordered(cycles: Cycle[]) {
  return (
    cycles.length > 0 &&
    cycles.every(
      ({ number }, index) => number !== null && (index === 0 || number > (cycles[index - 1]?.number ?? Infinity)),
    )
  )
}

export function trajectory(cell: Cell, metric: Metric, byNumber: boolean): Point[] {
  const base = metric === "soh" ? sohBaseline(cell.preview.metadata.nominalAh, cell.baseline) : cell.baseline
  return cell.preview.cycles.map((cycle, index) => [
    byNumber && cycle.number !== null ? cycle.number : index + 1,
    metric === "soh" || metric === "retention" ? retention(cycle, base) : cycle[metric],
  ])
}

/** A centered, display-only moving average. Never bridge null or skipped cycles. */
export function movingAverage(points: Point[]): Point[] {
  return points.map(([x], i) => {
    let total = 0
    for (let j = -2; j <= 2; j++) {
      const p = points[i + j]
      if (!p || p[0] !== x + j || p[1] === null) return [x, null]
      total += p[1]
    }
    return [x, total / 5]
  })
}

export function closestCycle(cycles: Cycle[], x: number, byNumber: boolean) {
  if (!byNumber) return Math.min(cycles.length - 1, Math.max(0, Math.round(x) - 1))
  let lo = 0,
    hi = cycles.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if ((cycles[mid]?.number ?? Infinity) < x) lo = mid + 1
    else hi = mid
  }
  if (lo === 0 || lo === cycles.length) return Math.min(lo, cycles.length - 1)
  return x - (cycles[lo - 1]?.number ?? 0) <= (cycles[lo]?.number ?? 0) - x ? lo - 1 : lo
}
