import type { FromSchema } from "json-schema-to-ts"

export const featureVersion = "batteryland.viq.v1"
export const modelVersion = "batteryland.cycle.v1"

/** Observation must end before a known EOL and cannot use more records than were collected. */
export function observationLimit(records: number | null, eol: number | null, rawLimit: number | null) {
  return Math.max(0, Math.min(records ?? 0, rawLimit ?? Infinity, eol === null ? Infinity : Math.ceil(eol) - 1))
}

const value = { type: "number" } as const
const bound = { type: ["number", "null"] } as const

export const predictionSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "estimate", "lower", "upper"],
    properties: {
      id: { type: "string", pattern: "^[0-9a-f]{32}$" },
      estimate: value,
      lower: bound,
      upper: bound,
    },
  },
} as const

export type Prediction = FromSchema<typeof predictionSchema>[number]
