import type { FromSchema } from "json-schema-to-ts"

const counter = { type: "integer", minimum: 0 } as const
const number = { type: "number" } as const
const nullable = { type: ["number", "null"] } as const
const stages = {
  type: ["array", "null"],
  maxItems: 64,
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      rate_in_C: number,
      current_in_A: number,
      voltage_in_V: number,
      power_in_W: number,
      start_soc: number,
      end_soc: number,
      time_in_s: number,
    },
  },
} as const
const example = { type: "array", maxItems: 3, items: { type: "integer", minimum: 1, maximum: 100 } } as const

/** Per-cell conditions and first-window counts are independent of the EOL label. */
export const auditSchema = {
  type: "object",
  additionalProperties: false,
  required: ["window", "charge", "discharge", "socShape"],
  properties: {
    charge: stages,
    discharge: stages,
    socShape: { type: "boolean" },
    window: {
      type: "object",
      additionalProperties: false,
      required: [
        "inspected",
        "first",
        "last",
        "invalid",
        "gaps",
        "contiguous",
        "present",
        "aligned",
        "timed",
        "fields",
        "examples",
      ],
      properties: {
        inspected: { type: "integer", minimum: 1, maximum: 100 },
        first: nullable,
        last: nullable,
        invalid: counter,
        gaps: counter,
        contiguous: counter,
        present: counter,
        aligned: counter,
        timed: counter,
        fields: {
          type: "object",
          maxProperties: 6,
          additionalProperties: {
            type: "object",
            additionalProperties: false,
            properties: {
              absent: counter,
              empty: counter,
              invalid: counter,
              present: counter,
              complete: counter,
              unaligned: counter,
            },
          },
        },
        examples: {
          type: "object",
          additionalProperties: false,
          required: ["gaps", "missing", "lengths"],
          properties: { gaps: example, missing: example, lengths: example },
        },
      },
    },
  },
} as const

const series = { type: "array", items: nullable, minItems: 1, maxItems: 100000 } as const
export const trajectorySchema = {
  type: "object",
  additionalProperties: false,
  required: ["numbers", "capacities"],
  properties: { numbers: series, capacities: series },
} as const
export type Audit = FromSchema<typeof auditSchema>
export type Protocol = Audit["charge"]
export type Trajectory = FromSchema<typeof trajectorySchema>
