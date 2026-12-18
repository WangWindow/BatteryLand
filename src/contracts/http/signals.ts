import type { FromSchema } from "json-schema-to-ts"
import type { CachedSummary, WindowData } from "../compute/signals"
import type { Devices } from "./devices"
import type { TrainingExtra } from "./environments"

export const comparisonLimit = 6

/** Keep storage part numbers private. A cycle's array position is its stable lookup key. */
export type Cycle = Omit<CachedSummary["cycles"][number], "part">
export interface CellPreview {
  digest: string
  cached: boolean
  audit?: CachedSummary["audit"]
  metadata: CachedSummary["metadata"]
  cycles: Cycle[]
}

export const previewSchema = {
  type: "object",
  additionalProperties: false,
  // Older clients may still send trusted. Preview always starts from an explicit user action.
  properties: { trusted: { const: true }, expected: { type: "string", pattern: "^[0-9a-f]{64}$" } },
} as const

export type PreviewRequest = FromSchema<typeof previewSchema>

/** The original cycle and sample offsets are zero-based. The end of a window is exclusive. */
export const windowQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["digest", "cycle", "start", "end", "budget"],
  properties: {
    digest: { type: "string", pattern: "^[0-9a-f]{64}$" },
    cycle: { type: "integer", minimum: 0, maximum: 99999 },
    start: { type: "integer", minimum: 0, maximum: 100000000 },
    end: { type: "integer", minimum: 1, maximum: 100000000 },
    budget: { type: "integer", minimum: 64, maximum: 4096 },
  },
} as const

export type WindowQuery = FromSchema<typeof windowQuerySchema>
export interface SignalWindow extends WindowData {
  start: number
  end: number
  cycle: number
  sampled: boolean
}

export interface EnvironmentStatus {
  updating: boolean
  missing?: Partial<Record<TrainingExtra, string[]>>
  windows: boolean
  interpreter: string | null
  installed: boolean
  checkedAt: number | null
  name: string | null
  mode: "external" | "managed" | "unavailable"
  state: "idle" | "preparing" | "ready" | "failed"
  phase: "probe" | null
  startedAt: number | null
  elapsedMs: number
  detail: string | null
  failure: string | null
  versions: {
    python: string
    polars: string
    numpy: string
    torch?: string
    cuda?: string
    onnx?: string
    onnxruntime?: string
    flower?: string
    packages?: Record<string, string>
  } | null
}

export interface CacheCleanup {
  removed: number
  bytes: number
  skipped: number
}

export interface CacheStatus {
  cacheBytes: number
  cacheLimit: number
  cacheEntries: number
}

export interface ReaderStatus extends EnvironmentStatus, CacheStatus {
  workerActive: boolean
}

export interface TrainingStatus extends EnvironmentStatus, CacheStatus, Devices {
  cacheEntryLimit: number
  parallelism: number
}
