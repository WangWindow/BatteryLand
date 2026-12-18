import { type CellCurve, trajectoryLimit } from "../../../contracts/http/observations"
import type { Line, Point } from "../../charts/curves/LinePlot"
import { type Axis, cellName, grouped, type Row } from "./classification"

export function sampleRows(rows: Row[]) {
  const valid = rows.filter((r) => r.cell.validPoints > 0 && r.cell.firstAh !== null)
  if (valid.length <= trajectoryLimit) return valid
  // Take a representative of each folder, then sample the remaining cells proportionally.
  const first = new Set<string>()
  const extras: Row[] = [],
    chosen: Row[] = []
  for (const r of valid) {
    const id = JSON.stringify([r.cell.sourceId, r.cell.group])
    if (first.has(id)) extras.push(r)
    else {
      first.add(id)
      chosen.push(r)
    }
  }
  if (chosen.length >= trajectoryLimit) return chosen.slice(0, trajectoryLimit)
  const remaining = trajectoryLimit - chosen.length
  for (let i = 0; i < remaining; i++) {
    const row = extras[Math.floor(((i + 0.5) * extras.length) / remaining)]
    if (row) chosen.push(row)
  }
  return chosen
}

const hues = [
  "1179bd",
  "1c908a",
  "c05c23",
  "9262be",
  "c14167",
  "78801f",
  "4871cc",
  "ab6744",
  "b353b9",
  "37925c",
  "bf8023",
  "6371a6",
  "7e4f90",
  "287c9c",
]
/** Preserve hex RGB for both the canvas and the WebGL scatter renderer. */
function color(index: number, dark: boolean, rank = 0.5) {
  const value = parseInt(hues[index % hues.length] ?? "1179bd", 16)
  const blend = dark ? 0.57 - 0.42 * rank : 0.27 - 0.55 * rank
  const component = (channel: number) =>
    Math.round(channel * (1 - Math.abs(blend)) + 255 * Math.max(0, blend))
      .toString(16)
      .padStart(2, "0")
  return `#${[value >> 16, (value >> 8) & 255, value & 255].map(component).join("")}`
}

export function colors(rows: Row[], axis: Axis, dark: boolean) {
  const groups = grouped(rows, (r) => r.values[axis])
  const legend = Array.from(groups).sort(([a], [b]) => a.localeCompare(b, "zh-CN", { numeric: true }))
  const byCell = new Map<string, string>()
  const labels = legend.map(([key, members], index) => {
    const labels = Array.from(
      new Set(members.flatMap(({ cell }) => (!cell.conflicting && cell.cycles != null ? [cell.cycles] : []))),
    ).sort((a, b) => a - b)
    const ranks = new Map(labels.map((label, i) => [label, labels.length > 1 ? i / (labels.length - 1) : 0.5]))
    for (const { digest, cell } of members)
      byCell.set(digest, color(index, dark, cell.cycles && !cell.conflicting ? ranks.get(cell.cycles) : undefined))
    return { key, n: members.length, color: color(index, dark) }
  })
  return { byCell, labels }
}

export function capacityPoints(curve: CellCurve, base: number, limit: number | null) {
  const data: Point[] = []
  let gap = false
  for (const [i, x] of curve.numbers.entries()) {
    const ah = curve.capacities[i]
    if (x == null || x < 0 || ah == null || ah < 0) {
      gap = true
      continue
    }
    if (limit !== null && x > limit) continue
    const prev = data.at(-1)
    if (prev && (gap || x <= prev[0])) data.push([x, null])
    data.push([x, ah / base])
    gap = false
  }
  return data
}

function smooth(data: Point[], window: number) {
  let start = 0,
    sum = 0
  return data.map(([x, y], i): Point => {
    if (y === null) {
      start = i + 1
      sum = 0
      return [x, null]
    }
    if (i - start >= window) sum -= data[start++]?.[1] ?? 0
    sum += y
    return [x, sum / (i - start + 1)]
  })
}

export type Scale = "relative" | "ah"
export type Style = "line" | "scatter" | "smooth"
export function traces(
  rows: Row[],
  curves: CellCurve[],
  palette: Map<string, string>,
  scale: Scale,
  style: Style,
  limit: number | null,
) {
  const byId = new Map(curves.map((c) => [c.digest, c]))
  const lines: Line[] = []
  let min = Infinity,
    max = -Infinity
  for (const { cell, digest } of rows) {
    const curve = byId.get(digest)
    if (!curve || !cell.firstAh) continue
    const data = capacityPoints(curve, scale === "ah" ? 1 : cell.firstAh / 100, limit)
    if (!data.length) continue
    for (const [x] of data) {
      min = Math.min(min, x)
      max = Math.max(max, x)
    }
    lines.push({
      id: digest,
      label: cellName(cell),
      color: palette.get(digest) ?? "#1179bd",
      unit: scale === "ah" ? "Ah" : "%",
      points: style === "smooth" ? smooth(data, 5) : data,
      dashed: !cell.cycles || cell.conflicting,
      faint: rows.length > 24,
      scatter: style === "scatter",
    })
  }
  return { min, max: Math.max(max, min + 1), lines }
}

export function closestRecord({ numbers, capacities }: CellCurve, x: number) {
  let distance = Infinity
  let ordinal: number | undefined
  for (const [i, n] of numbers.entries()) {
    if (n == null || capacities[i] == null) continue
    const d = Math.abs(n - x)
    if (d < distance) {
      distance = d
      ordinal = i
    }
  }
  return ordinal
}
