import type { FromSchema } from "json-schema-to-ts"
import { auditSchema, trajectorySchema } from "./observations"

export const channels = ["timeS", "voltageV", "currentA", "chargeAh", "dischargeAh", "temperatureC"] as const
export type Channel = (typeof channels)[number]

const scalar = { type: ["number", "null"] } as const
const text = { type: ["string", "null"], maxLength: 256 } as const
const rates = { type: "array", items: { type: "number" }, maxItems: 64 } as const
const index = { type: "integer", minimum: 0 } as const
const cycleCount = { type: "integer", minimum: 1, maximum: 100000 } as const

export const qualityRules = [
  "missingNumber",
  "cycleOrder",
  "empty",
  "missingChannel",
  "gaps",
  "timeOrder",
  "nonPositiveVoltage",
  "noDischarge",
] as const
export type QualityRule = (typeof qualityRules)[number]

const qualitySchema = {
  type: "object",
  additionalProperties: false,
  required: ["cycles", "points", "temperatureCycles", "temperatureMin", "temperatureMax", "issues"],
  properties: {
    cycles: cycleCount,
    stats: {
      type: "object",
      propertyNames: { enum: channels },
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["count", "min", "mean", "max"],
        properties: { count: index, min: { type: "number" }, max: { type: "number" }, mean: { type: "number" } },
      },
    },
    // Older snapshots have no prefix. An empty prefix denotes no cycle ahead of its record number.
    numberPrefix: { type: "array", items: scalar, maxItems: 200 },
    points: index,
    temperatureCycles: index,
    temperatureMin: scalar,
    temperatureMax: scalar,
    issues: {
      type: "array",
      maxItems: qualityRules.length,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rule", "count", "positions"],
        properties: {
          rule: { enum: qualityRules },
          count: cycleCount,
          positions: { type: "array", items: index, minItems: 1, maxItems: 12, uniqueItems: true },
        },
      },
    },
  },
} as const

/** Bounds and field names at the Python process and cache boundary. */
export const summarySchema = {
  type: "object",
  additionalProperties: false,
  required: ["metadata", "cycles"],
  properties: {
    // Existing v1 cache entries contain only metadata and cycle summaries.
    quality: qualitySchema,
    audit: auditSchema,
    metadata: {
      type: "object",
      additionalProperties: false,
      required: [
        "cellId",
        "formFactor",
        "anode",
        "cathode",
        "electrolyte",
        "nominalAh",
        "minVoltageV",
        "maxVoltageV",
        "chargeRates",
        "dischargeRates",
        "socInterval",
      ],
      properties: {
        cellId: text,
        formFactor: text,
        anode: text,
        cathode: text,
        electrolyte: text,
        nominalAh: scalar,
        minVoltageV: scalar,
        maxVoltageV: scalar,
        chargeRates: rates,
        dischargeRates: rates,
        socInterval: { type: ["array", "null"], items: scalar, minItems: 2, maxItems: 2 },
      },
    },
    cycles: {
      type: "array",
      minItems: 1,
      maxItems: 100000,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["number", "points", "part", "chargeAh", "dischargeAh", "durationS", "channels"],
        properties: {
          number: scalar,
          points: index,
          part: { type: ["integer", "null"], minimum: 0, maximum: 99999 },
          chargeAh: scalar,
          dischargeAh: scalar,
          durationS: scalar,
          channels: { type: "array", items: { enum: channels }, maxItems: channels.length, uniqueItems: true },
        },
      },
    },
  },
} as const

export type CachedSummary = FromSchema<typeof summarySchema>

export const profileSchema = {
  type: "object",
  additionalProperties: false,
  required: ["metadata", "quality"],
  properties: {
    metadata: summarySchema.properties.metadata,
    quality: qualitySchema,
    audit: auditSchema,
    trajectory: trajectorySchema,
  },
} as const
export type CellProfile = FromSchema<typeof profileSchema>

const series = { type: "array", items: scalar, maxItems: 4096 } as const
const offsets = { type: "array", items: index, maxItems: 4096 } as const

function perChannel<T extends typeof series | typeof offsets>(column: T) {
  return {
    type: "object",
    additionalProperties: false,
    required: channels,
    properties: {
      timeS: column,
      voltageV: column,
      currentA: column,
      chargeAh: column,
      dischargeAh: column,
      temperatureC: column,
    },
  } as const
}

/** All series share samples. A break is the offset of the first point after a hidden gap. */
export const windowSchema = {
  type: "object",
  additionalProperties: false,
  required: ["samples", "values", "breaks"],
  properties: { samples: offsets, values: perChannel(series), breaks: perChannel(offsets) },
} as const
export type WindowData = FromSchema<typeof windowSchema>
