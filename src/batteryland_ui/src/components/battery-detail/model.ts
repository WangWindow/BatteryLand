import type { CyclePage, CycleSample } from "@/api/client"

/** Number of cycles shown by the "前 100 cycle" trajectory window. */
export const EARLY_CYCLES = 100
/** Half-width of the window centred on the dataset EOL label. */
export const EOL_HALF_WINDOW = 200
/** How many colour-coded cycles the multi-cycle overlay requests by default. */
export const MULTI_SERIES_DEFAULT = 12
export const MULTI_SERIES_OPTIONS = [12, 24, 48, 100] as const
/** Cycle sample requests are expensive worker tasks; keep the browser queue small. */
export const MULTI_SERIES_CONCURRENCY = 3

export type CapacityUnit = "relative" | "absolute"
export type TrajectoryWindow = "all" | "early" | "eol"
export type CycleSignal = "discharge" | "charge"

export type CycleRow = {
  number: number
  discharge: number | null
  charge: number | null
}

export type RecordedCycle = { number: number; index: number }

export function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

export function stripPkl(name: string): string {
  return name.replace(/\.pkl(?:\.xz)?$/i, "")
}

export function cycleRows(page: CyclePage | undefined): CycleRow[] {
  if (!page) return []
  return page.number.map((number, index) => ({
    number,
    discharge: finiteNumber(page.discharge_ah[index]) ? page.discharge_ah[index] : null,
    charge: finiteNumber(page.charge_ah[index]) ? page.charge_ah[index] : null,
  }))
}

/** Cycle numbers that have a valid integer identity, sorted and de-duplicated. */
export function recordedCycles(rows: CycleRow[], start = 1, end = Number.POSITIVE_INFINITY): RecordedCycle[] {
  const entries = rows
    .map((row, index) => ({ number: row.number, index }))
    .filter((row) => Number.isInteger(row.number) && row.number >= start && row.number <= end)
    .sort((left, right) => left.number - right.number || left.index - right.index)
  return entries.filter((row, index) => index === 0 || row.number !== entries[index - 1].number)
}

/** Pick at most `count` evenly spread items, keeping both endpoints. */
export function selectEvenly<T>(items: T[], count: number): T[] {
  if (count <= 0 || !items.length) return []
  if (items.length <= count) return items
  if (count === 1) return [items[0]]
  const chosen = new Set<number>()
  for (let step = 0; step < count; step++) {
    const target = step / (count - 1)
    let best = -1
    for (let index = 0; index < items.length; index++) {
      if (chosen.has(index)) continue
      if (
        best < 0 ||
        Math.abs(index / (items.length - 1) - target) < Math.abs(best / (items.length - 1) - target)
      ) {
        best = index
      }
    }
    if (best >= 0) chosen.add(best)
  }
  return [...chosen].sort((left, right) => left - right).map((index) => items[index])
}

/** Exact recorded cycle number, or the nearest recorded one. */
export function nearestRecorded(rows: CycleRow[], target: number): RecordedCycle | null {
  const recorded = recordedCycles(rows)
  if (!recorded.length || !Number.isFinite(target)) return null
  const exact = recorded.find((row) => row.number === target)
  if (exact) return exact
  return recorded.reduce((best, row) =>
    Math.abs(row.number - target) < Math.abs(best.number - target) ? row : best,
  )
}

export function exactRecorded(rows: CycleRow[], target: number): RecordedCycle | null {
  return recordedCycles(rows).find((row) => row.number === target) ?? null
}

/** Convert one discharge capacity for the trajectory y-axis. */
export function capacityValue(
  capacity: number | null,
  unit: CapacityUnit,
  baseline: number | null,
): number | null {
  if (!finiteNumber(capacity)) return null
  if (unit === "absolute") return capacity
  if (!finiteNumber(baseline) || baseline <= 0) return null
  return (capacity / baseline) * 100
}

export function capacityPoints(
  rows: CycleRow[],
  unit: CapacityUnit,
  baseline: number | null,
): [number, number][] {
  return rows.flatMap((row) => {
    const value = capacityValue(row.discharge, unit, baseline)
    return value === null ? [] : [[row.number, value] as [number, number]]
  })
}

export function capacityRange(rows: CycleRow[]): { first: number | null; last: number | null } {
  let first: number | null = null
  let last: number | null = null
  for (const row of rows) {
    if (!Number.isFinite(row.number)) continue
    first = first === null ? row.number : Math.min(first, row.number)
    last = last === null ? row.number : Math.max(last, row.number)
  }
  return { first, last }
}

/** x-axis domain for the three trajectory windows, mirroring the legacy rules. */
export function trajectoryDomain(
  window: TrajectoryWindow,
  input: {
    early: number
    last: number | null
    label: number | null
    compareLast?: number | null
    compareLabel?: number | null
  },
): [number, number] {
  if (window === "early") return [0, Math.max(1, input.early)]
  if (window === "eol" && finiteNumber(input.label) && input.label > 0) {
    return [Math.max(0, input.label - EOL_HALF_WINDOW), input.label + EOL_HALF_WINDOW]
  }
  const dataMax = Math.max(1, input.last ?? 0, input.compareLast ?? 0)
  const markerMax = Math.max(0, input.label ?? 0, input.compareLabel ?? 0)
  if (markerMax > dataMax) return [0, markerMax + Math.max(1, markerMax * 0.02)]
  return [0, dataMax]
}

/** Plot points for a decimated cycle series. */
export function samplePoints(
  sample: CycleSample | null | undefined,
  field: 1 | 2 | 3 | 4,
  useSampleNumbers = false,
): [number, number][] {
  if (!sample) return []
  return sample.points.flatMap((row, position) => {
    const x = useSampleNumbers ? (sample.sample_indices[position] ?? position) : row[0]
    const y = row[field]
    if (!finiteNumber(x) || !finiteNumber(y)) return []
    return [[x, y] as [number, number]]
  })
}

export function hasMinuteData(sample: CycleSample | null | undefined): boolean {
  if (sample?.time_unit !== "min") return false
  return samplePoints(sample, 1).length >= 2
}

export function incrementalPoints(
  curve: { status: string; points: [number, number][] } | null | undefined,
): [number, number][] {
  if (curve?.status !== "ready") return []
  return curve.points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)) as [number, number][]
}

export const META_LABELS = [
  ["form_factor", "电池形态"],
  ["cathode_material", "正极材料"],
  ["anode_material", "负极材料"],
  ["electrolyte_material", "电解液"],
  ["nominal_capacity_in_Ah", "标称容量 (Ah)"],
  ["SOC_interval", "SOC 区间"],
  ["min_voltage_limit_in_V", "最低电压 (V)"],
  ["max_voltage_limit_in_V", "最高电压 (V)"],
  ["charge_protocol", "充电协议"],
  ["discharge_protocol", "放电协议"],
] as const

export const PROTOCOL_FIELDS = [
  ["rate_in_C", "倍率", "C"],
  ["current_in_A", "电流", "A"],
  ["voltage_in_V", "电压", "V"],
  ["power_in_W", "功率", "W"],
  ["start_voltage_in_V", "起始电压", "V"],
  ["end_voltage_in_V", "结束电压", "V"],
  ["start_soc", "起始 SOC", ""],
  ["end_soc", "结束 SOC", ""],
] as const

const PROTOCOL_VALUE =
  /['"]?([A-Za-z_]\w*)['"]?\s*:\s*(None|True|False|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g

/** Old catalog rows stringify protocol dicts; recover the numeric stage fields for display. */
function parseProtocolStage(value: string): Record<string, unknown> | null {
  const text = value.trim()
  if (!text.startsWith("{") || !text.endsWith("}")) return null
  const stage: Record<string, unknown> = {}
  for (const match of text.matchAll(PROTOCOL_VALUE)) {
    const raw = match[2]
    let parsed: unknown = raw
    if (raw === "None") parsed = null
    else if (raw === "True") parsed = true
    else if (raw === "False") parsed = false
    else if (raw.startsWith("'") || raw.startsWith('"')) parsed = raw.slice(1, -1)
    else parsed = Number(raw)
    stage[match[1]] = parsed
  }
  return Object.keys(stage).length ? stage : null
}

export type ProtocolStages = { kind: "missing" } | { kind: "invalid" } | { kind: "stages"; stages: unknown[] }

export function protocolStages(value: unknown): ProtocolStages {
  if (value == null || (Array.isArray(value) && value.length === 0)) return { kind: "missing" }
  if (!Array.isArray(value)) return { kind: "invalid" }
  return {
    kind: "stages",
    stages: value.map((stage) => {
      if (stage && typeof stage === "object" && !Array.isArray(stage)) return stage
      if (typeof stage === "string") return parseProtocolStage(stage) ?? stage
      return stage
    }),
  }
}

function formatProtocolNumber(value: number): string {
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 4 })
}

/** One stage line using the legacy field order, labels and units. */
export function protocolStageText(stage: unknown): string {
  if (!stage || typeof stage !== "object" || Array.isArray(stage)) return "结构待核对"
  const record = stage as Record<string, unknown>
  const parts: string[] = []
  for (const [key, label, unit] of PROTOCOL_FIELDS) {
    const value = record[key]
    if (value === null || value === undefined || value === "") continue
    if (finiteNumber(value)) {
      parts.push(`${label} ${formatProtocolNumber(value)}${unit ? ` ${unit}` : ""}`)
    } else {
      parts.push(`${label}字段原值 ${String(value)}`)
    }
  }
  return parts.join("、") || "控制字段未提供"
}

export function formatCount(value: number | null | undefined): string {
  return finiteNumber(value) ? value.toLocaleString("zh-CN", { maximumFractionDigits: 0 }) : "—"
}

export function formatValue(value: number | null | undefined, digits = 4): string {
  if (!finiteNumber(value)) return "—"
  if (Math.abs(value) > 0 && Math.abs(value) < 0.01) {
    return Number(value.toPrecision(3)).toLocaleString("zh-CN", { maximumFractionDigits: 10 })
  }
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits })
}

export function formatAh(value: number | null | undefined): string {
  return formatValue(value, 4)
}

export function formatMetadata(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length ? value.map((item) => formatMetadata(item)).join(" ～ ") : "未提供"
  }
  if (value === null || value === undefined) return "未提供"
  if (finiteNumber(value)) return formatValue(value, 3)
  if (typeof value === "string") {
    const text = value.trim()
    return !text || /^[—–-]+$/.test(text) ? "未提供" : text
  }
  return String(value)
}

export function metadataText(key: string, value: unknown): string {
  if (key === "SOC_interval") {
    if (value == null || (Array.isArray(value) && value.length === 0)) return "未提供"
    return JSON.stringify(value)
  }
  return formatMetadata(value)
}
