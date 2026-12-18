import type { FromSchema } from "json-schema-to-ts"
import { steps } from "../compute/incremental"

export const incrementalQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["digest", "cycle", "phase", "stepMV"],
  properties: {
    digest: { type: "string", pattern: "^[0-9a-f]{64}$" },
    cycle: { type: "integer", minimum: 0, maximum: 99999 },
    phase: { enum: ["charge", "discharge"] },
    stepMV: { enum: steps },
    method: { enum: ["measured", "binned"] },
  },
} as const
export type IncrementalQuery = FromSchema<typeof incrementalQuerySchema>
