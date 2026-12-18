import type { FromSchema } from "json-schema-to-ts"

export const steps = [1, 2, 5, 10, 20] as const
const index = { type: "integer", minimum: 0 } as const
const number = { type: "number" } as const
const interval = {
  type: "object",
  additionalProperties: false,
  required: ["first", "last", "midpointV", "deltaV", "deltaAh", "slope"],
  properties: {
    first: index,
    last: index,
    midpointV: number,
    deltaV: number,
    deltaAh: { type: "number", minimum: 0 },
    slope: number,
  },
} as const
export const incrementalSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["reason"],
      properties: { reason: { enum: ["missing", "unstable", "short", "dense", "samples", "span", "bins"] } },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["start", "end", "currentA", "available", "intervals"],
      properties: {
        start: index,
        end: index,
        currentA: number,
        available: index,
        intervals: { type: "array", minItems: 3, maxItems: 4096, items: interval },
      },
    },
  ],
} as const

export type IncrementalData = FromSchema<typeof incrementalSchema>
export type Interval = FromSchema<typeof interval>
export type Trace = Extract<IncrementalData, { intervals: Interval[] }>
