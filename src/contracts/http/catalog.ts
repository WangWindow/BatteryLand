import lifeClasses from "../../deeplatform/schemas/batterylife.classes.json" with { type: "json" }
import { type CellProfile, type QualityRule, qualityRules } from "../compute/signals"

import type { Group } from "./data"

export const temperatureBands = ["sub0", "0to15", "15to30", "30to45", "over45", "unknown"] as const
export type TemperatureBand = (typeof temperatureBands)[number]
export const capacityBands = ["sub1", "1to5", "5to20", "20to100", "over100", "unknown"] as const
export type CapacityBand = (typeof capacityBands)[number]
export function capacityBand(n: number | null): CapacityBand {
  if (n === null || n <= 0) return "unknown"
  if (n < 1) return "sub1"
  if (n < 5) return "1to5"
  if (n < 20) return "5to20"
  if (n < 100) return "20to100"
  return "over100"
}

/** The UI and SQL selector use the same half-open intervals as the two BatteryLife loaders. */
export type LifeBand = `lt${number}` | `${number}to${number}` | `gte${number}`
const ranges = Object.values(lifeClasses)
if (!ranges.length) throw new Error("BatteryLife 寿命分组不能为空。")
export const lifeRanges = ranges.map((bounds, index) => {
  const [low, high] = bounds
  if (
    bounds.length !== 2 ||
    typeof low !== "number" ||
    !Number.isSafeInteger(low) ||
    low !== (ranges[index - 1]?.[1] ?? 0) ||
    (index === ranges.length - 1) !== (high === null) ||
    (high !== null && (typeof high !== "number" || !Number.isSafeInteger(high) || high <= low))
  )
    throw new Error("BatteryLife 寿命分组应从 0 连续递增，末组上限留空。")
  const band: LifeBand = high === null ? `gte${low}` : low ? `${low}to${high - 1}` : `lt${high}`
  return { band, min: Math.max(1, low), max: high === null ? null : high - 1 }
})
export const lifeBands = lifeRanges.map(({ band }) => band)
const decimal = { type: "string", maxLength: 24, pattern: "^(?:-?\\d+(?:\\.\\d+)?)?$" } as const
const term = { type: "string", maxLength: 256 } as const
export const reviewFilters = {
  life: { enum: ["", ...lifeBands] },
  review: {
    enum: [
      "all",
      "pending",
      "incomplete",
      "failed",
      "ready",
      "issues",
      "clear",
      "copies",
      "identity",
      "conflicting",
      "libraryCopies",
      "libraryConflicts",
    ],
  },
  material: term,
  cathode: term,
  form: term,
  capacity: { enum: ["", ...capacityBands] },
  peak: { enum: ["", ...temperatureBands] },
  minAh: decimal,
  maxAh: decimal,
  chargeProtocol: { type: "string", maxLength: 1800 },
  dischargeProtocol: { type: "string", maxLength: 1800 },
  chargeRate: decimal,
  dischargeRate: decimal,
  minTemp: decimal,
  maxTemp: decimal,
  issue: { enum: ["", ...qualityRules] },
} as const

export const noReviewFilters = {
  life: "",
  review: "all",
  material: "",
  cathode: "",
  form: "",
  capacity: "",
  peak: "",
  minAh: "",
  maxAh: "",
  chargeProtocol: "",
  dischargeProtocol: "",
  chargeRate: "",
  dischargeRate: "",
  minTemp: "",
  maxTemp: "",
  issue: "",
} as const

export type FileReview = { checkedAt: number } & (
  | { error: string; profile: null }
  | { error: null; profile: CellProfile; digest: string; material: string; identical: number; related: number }
)

export interface SelectionInfo {
  key: string
  count: number
  bytes: number
  reviewed: number
  outdated: number
  failed: number
  contents: number
  labelledContents: number
  conflicts: number
  labelled: number
  problems: number
  groups: { name: string; count: number }[]
}

export interface CartFile {
  id: string
  group: string
  name: string
  cellId: string | null
  bytes: number
  digest: string | null
  cycles: number | null
  error: string | null
  duplicateOf: string | null
  conflict: boolean
}
export interface Cart {
  summary: SelectionInfo
  groups: { name: string; membership: string; files: CartFile[] }[]
}

export interface ProfileFlow {
  material: string
  capacity: CapacityBand
  review: "issues" | "clear"
  files: number
}

export interface ProtocolFlow {
  material: string
  chargeProtocol: string
  dischargeProtocol: string
  files: number
}
export interface ConditionFlow {
  form: string
  material: string
  peak: TemperatureBand
  files: number
}

export interface SourceMatch {
  id: string
  files: number
  matched: number
  reviewed: number
  bytes: number
}

export interface Catalog {
  groups: Group[]
  lifetimes: { band: LifeBand; files: number; min: number; max: number; mean: number }[]
  issuesByRule: { rule: QualityRule; files: number }[]
  knownCells: number
  missingIds: number
  sharedNames: number
  conditions: ConditionFlow[]
  reviewed: number
  outdated: number
  labelledCells: number
  beyond: number
  contents: number
  failed: number
  pending: number
  issues: number
  copies: number
  conflicts: number
  cycles: number
  points: number
  materials: string[]
  cathodes: { material: string; value: string; files: number }[]
  forms: string[]
  flows: ProfileFlow[]
  protocols: ProtocolFlow[]
}

export interface InspectionJob {
  id: string
  sourceId: string
  state: "running" | "stopping" | "completed" | "stopped" | "failed"
  total: number
  completed: number
  failed: number
  reused: number
  workers: number
  inFlight: number
  paused: boolean
  peakWorkers: number
  reason: string | null
  current: string | null
  startedAt: number
  finishedAt: number | null
  error: string | null
}
