import type { FromSchema } from "json-schema-to-ts"
import type { Audit, Trajectory } from "../compute/observations"
import type { FileReview } from "./catalog"
import type { IndexedFile } from "./data"

/** One stable representative for each content digest within the requested scope. */
export interface AnalyzedCell extends IndexedFile {
  sourceId: string
  sourceName: string
  review: Extract<FileReview, { error: null }>
  audit: Audit | null
  maxCycle: number | null
  validPoints: number
  firstAh: number | null
  paths: number
  conflicting: boolean
  maxLabel: number | null
}
export interface CellPage {
  items: AnalyzedCell[]
  after: string | null
}
/** Per-request bound. The overview reads all eligible digests in batches. */
export const trajectoryBatchSize = 300
export const compareLimit = 200
const digest = { type: "string", pattern: "^[0-9a-f]{64}$" } as const
export const trajectoriesSchema = {
  type: "object",
  additionalProperties: false,
  required: ["digests", "full"],
  properties: {
    digests: { type: "array", minItems: 1, maxItems: trajectoryBatchSize, items: digest, uniqueItems: true },
    full: { type: "boolean" },
  },
} as const
export type TrajectoryRequest = FromSchema<typeof trajectoriesSchema>
export interface CellCurve extends Trajectory {
  digest: string
  nominalAh: number | null
  firstAh: number | null
}
