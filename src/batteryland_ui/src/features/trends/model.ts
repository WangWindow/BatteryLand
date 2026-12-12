import type { CyclePage } from "@/api/client"
import type { Schema } from "@/api/types"
import { finiteNumber, stripPkl } from "@/features/battery-detail/model"

export type Classification = Schema["ClassificationItem"]
export type TrajectoryItem = Schema["TrajectoryItem"]
export type CapacityUnit = "relative" | "absolute"
export type FailureEntry = { id: string; label: string; message: string }
export type ChartSeries = {
  id: string
  name: string
  color: string
  points: SeriesPoint[]
}

/** The backend accepts at most 200 explicit battery ids per trajectory request. */
export const MAX_SELECTED = 200
/** Legacy drawing budget; cap very long absolute series while keeping peaks. */
export const MAX_DRAW_POINTS = 1600
export const TRAJECTORY_POLL_MS = 2000
export const CYCLE_PRESETS = [100, 500] as const

export type CandidateFilters = {
  source: string
  cathode: string
  formFactor: string
  capacityBand: string
  chargeStage: string
  chargeControl: string
  dischargeStage: string
  soc: string
  chargeRate: string
  dischargeRate: string
  query: string
}

export const EMPTY_FILTERS: CandidateFilters = {
  source: "",
  cathode: "",
  formFactor: "",
  capacityBand: "",
  chargeStage: "",
  chargeControl: "",
  dischargeStage: "",
  soc: "",
  chargeRate: "",
  dischargeRate: "",
  query: "",
}

export type CandidateFacet = Exclude<keyof CandidateFilters, "query">
export type RateFacet = "chargeRate" | "dischargeRate"
export type FacetOption = { value: string; label: string }

export function displayName(fileName: string): string {
  return stripPkl(fileName)
}

export function formatNumber(value: number, digits = 1): string {
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits })
}

/** Legacy capacity wording: a missing value, a finite value in Ah, or the raw text. */
export function capacityText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "未提供"
  const numeric = typeof value === "number" ? value : Number(value)
  if (Number.isFinite(numeric)) return `${formatNumber(numeric, 3)} Ah`
  return `待核对：${String(value)}`
}

export function hasCandidateFilters(filters: CandidateFilters): boolean {
  return Object.values(filters).some(Boolean)
}

export function candidateFacetValue(row: Classification, facet: CandidateFacet): string {
  switch (facet) {
    case "source":
      return row.source_name
    case "cathode":
      return row.categories.cathode
    case "formFactor":
      return row.categories.form_factor
    case "capacityBand":
      return row.categories.capacity_band
    case "chargeStage":
      return row.categories.charge_protocol
    case "chargeControl":
      return row.categories.charge_control_kind
    case "dischargeStage":
      return row.categories.discharge_protocol
    case "soc":
      return row.categories.soc
    case "chargeRate":
      return finiteNumber(row.charge_rate_in_c) ? String(row.charge_rate_in_c) : ""
    case "dischargeRate":
      return finiteNumber(row.discharge_rate_in_c) ? String(row.discharge_rate_in_c) : ""
  }
}

export function candidateFacetOptions(rows: Classification[], facet: CandidateFacet): string[] {
  const values = new Set<string>()
  for (const row of rows) {
    const value = candidateFacetValue(row, facet)
    if (value) values.add(value)
  }
  return [...values].sort((left, right) => left.localeCompare(right, "zh-CN", { numeric: true }))
}

export function candidateRate(row: Classification, facet: RateFacet): number | null {
  const value = facet === "chargeRate" ? row.charge_rate_in_c : row.discharge_rate_in_c
  return finiteNumber(value) && value > 0 ? value : null
}

/** Legacy single-stage rate options: distinct positive C values with a "C" label. */
export function candidateRateOptions(rows: Classification[], facet: RateFacet): FacetOption[] {
  const rates = new Set<number>()
  for (const row of rows) {
    const rate = candidateRate(row, facet)
    if (rate !== null) rates.add(rate)
  }
  return [...rates]
    .sort((left, right) => left - right)
    .map((rate) => ({ value: String(rate), label: `${formatNumber(rate, 4)} C` }))
}

export function candidateMatches(row: Classification, filters: CandidateFilters): boolean {
  return (
    (!filters.source || row.source_name === filters.source) &&
    (!filters.cathode || row.categories.cathode === filters.cathode) &&
    (!filters.formFactor || row.categories.form_factor === filters.formFactor) &&
    (!filters.capacityBand || row.categories.capacity_band === filters.capacityBand) &&
    (!filters.chargeStage || row.categories.charge_protocol === filters.chargeStage) &&
    (!filters.chargeControl || row.categories.charge_control_kind === filters.chargeControl) &&
    (!filters.dischargeStage || row.categories.discharge_protocol === filters.dischargeStage) &&
    (!filters.soc || row.categories.soc === filters.soc) &&
    (!filters.chargeRate || String(candidateRate(row, "chargeRate")) === filters.chargeRate) &&
    (!filters.dischargeRate || String(candidateRate(row, "dischargeRate")) === filters.dischargeRate) &&
    (!filters.query.trim() ||
      `${row.source_name} ${row.file_name}`
        .toLocaleLowerCase()
        .includes(filters.query.trim().toLocaleLowerCase()))
  )
}

export function filterCandidates(rows: Classification[], filters: CandidateFilters): Classification[] {
  return rows.filter((row) => candidateMatches(row, filters))
}

/** Keep the first row for each content digest and report how many copies were skipped. */
export function uniqueClassifications(rows: Classification[]): {
  rows: Classification[]
  skipped: number
} {
  const seen = new Set<string>()
  const unique: Classification[] = []
  let skipped = 0
  for (const row of rows) {
    if (row.is_duplicate || seen.has(row.content_sha256)) {
      skipped += 1
      continue
    }
    seen.add(row.content_sha256)
    unique.push(row)
  }
  return { rows: unique, skipped }
}

/** Resolve URL battery IDs in order, skipping unknown and repeated IDs. */
export function classificationsForIds(
  rows: Classification[],
  ids: readonly string[],
  limit = MAX_SELECTED,
): Classification[] {
  const byId = new Map(rows.map((row) => [row.battery_id, row]))
  const selected: Classification[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (selected.length >= limit) break
    const row = byId.get(id)
    if (!row || seen.has(id)) continue
    seen.add(id)
    selected.push(row)
  }
  return selected
}

/** [cycle, value] pairs; a null value breaks the line without inventing a slope. */
export type SeriesPoint = [number, number | null]

function pushGap(points: SeriesPoint[]): void {
  const previous = points.at(-1)
  if (!previous || previous[1] === null) return
  points.push([previous[0], null])
}

export function relativePoints(
  series: Schema["TrajectorySeries"] | null | undefined,
  maxCycle: number | null,
): SeriesPoint[] {
  if (!series) return []
  const points: SeriesPoint[] = []
  let gap = false
  for (let index = 0; index < series.cycle.length; index += 1) {
    const cycle = series.cycle[index]
    const relative = series.relative[index]
    if (!finiteNumber(cycle) || cycle < 0 || (maxCycle !== null && cycle > maxCycle)) {
      gap = true
      continue
    }
    if (!finiteNumber(relative) || relative < 0) {
      gap = true
      continue
    }
    if (gap) {
      pushGap(points)
      gap = false
    }
    points.push([cycle, relative])
  }
  return points
}

export function absolutePoints(page: CyclePage | null | undefined, maxCycle: number | null): SeriesPoint[] {
  if (!page) return []
  const points: SeriesPoint[] = []
  let gap = false
  for (let index = 0; index < page.number.length; index += 1) {
    const cycle = page.number[index]
    const discharge = page.discharge_ah[index]
    if (!finiteNumber(cycle) || cycle < 0 || (maxCycle !== null && cycle > maxCycle)) {
      gap = true
      continue
    }
    if (!finiteNumber(discharge) || discharge < 0) {
      gap = true
      continue
    }
    if (gap) {
      pushGap(points)
      gap = false
    }
    points.push([cycle, discharge])
  }
  return points
}

function thinSegment(segment: SeriesPoint[], budget: number): SeriesPoint[] {
  const last = segment.at(-1)
  if (!last) return []
  if (segment.length <= budget || budget < 3) {
    return segment.length <= budget ? segment : [segment[0], last]
  }
  const result: SeriesPoint[] = [segment[0]]
  const buckets = Math.floor((budget - 2) / 2)
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = 1 + Math.floor((bucket * (segment.length - 2)) / buckets)
    const end = 1 + Math.floor(((bucket + 1) * (segment.length - 2)) / buckets)
    let low = start
    let high = start
    for (let index = start + 1; index < end; index += 1) {
      const value = segment[index][1] as number
      if (value < (segment[low][1] as number)) low = index
      if (value > (segment[high][1] as number)) high = index
    }
    result.push(segment[Math.min(low, high)])
    if (high !== low) result.push(segment[Math.max(low, high)])
  }
  result.push(last)
  return result
}

/**
 * Draw a long series at a bounded cost, keeping each segment's first/last point
 * and its peaks. Gap markers survive so missing records stay visible.
 */
export function thinSeries(points: SeriesPoint[], maxPoints = MAX_DRAW_POINTS): SeriesPoint[] {
  const segments: SeriesPoint[][] = []
  let segment: SeriesPoint[] = []
  for (const point of points) {
    if (point[1] === null) {
      if (segment.length) segments.push(segment)
      segment = []
      continue
    }
    segment.push(point)
  }
  if (segment.length) segments.push(segment)
  const valid = segments.reduce((total, part) => total + part.length, 0)
  if (valid <= maxPoints || segments.length === 0) return points

  const budgets = segments.map(() => 2)
  let remaining = maxPoints - segments.length * 2
  while (remaining > 0) {
    let grew = false
    for (let index = 0; index < segments.length && remaining > 0; index += 1) {
      if (budgets[index] < segments[index].length) {
        budgets[index] += 1
        remaining -= 1
        grew = true
      }
    }
    if (!grew) break
  }

  const result: SeriesPoint[] = []
  segments.forEach((part, index) => {
    if (index > 0) pushGap(result)
    result.push(...thinSegment(part, budgets[index]))
  })
  return result
}

export function chartBounds(
  series: SeriesPoint[][],
  maxCycle: number | null,
  unit: CapacityUnit,
): { xMax: number; yMin: number; yMax: number } | null {
  let xMax = maxCycle ?? 1
  let minimum = Number.POSITIVE_INFINITY
  let maximum = Number.NEGATIVE_INFINITY
  for (const points of series) {
    for (const [x, y] of points) {
      if (!finiteNumber(x)) continue
      if (maxCycle !== null && x > maxCycle) continue
      if (maxCycle === null) xMax = Math.max(xMax, x)
      if (finiteNumber(y)) {
        minimum = Math.min(minimum, y)
        maximum = Math.max(maximum, y)
      }
    }
  }
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return null
  const pad = Math.max((maximum - minimum) * 0.09, unit === "relative" ? 2 : 0.02)
  return {
    xMax: Math.max(1, xMax),
    yMin: Math.max(0, minimum - pad),
    yMax: maximum + pad,
  }
}

export function relativeToAbsolute(relative: number | null, baseline: number | null): number | null {
  if (!finiteNumber(relative) || !finiteNumber(baseline) || baseline <= 0) return null
  return (relative / 100) * baseline
}

export function absoluteToRelative(capacity: number | null, baseline: number | null): number | null {
  if (!finiteNumber(capacity) || !finiteNumber(baseline) || baseline <= 0) return null
  return (capacity / baseline) * 100
}

export function shouldPollTrajectories(items: TrajectoryItem[] | null | undefined): boolean {
  return Boolean(items?.some((item) => item.status === "queued" || item.status === "running"))
}

/** Stable chart colour per battery: the token palette first, then a golden-angle hue. */
export function seriesColor(index: number, base: string[], dark: boolean): string {
  const position = Math.max(0, Math.trunc(index))
  if (position < base.length) return base[position]
  const hue = Math.round((position - base.length) * 137.508 + 22) % 360
  return `hsl(${hue} 62% ${dark ? 66 : 40}%)`
}
