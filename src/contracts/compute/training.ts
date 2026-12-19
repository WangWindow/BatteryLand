import type { FromSchema } from "json-schema-to-ts"

export const featureVersion = "batteryland.viq.v1"
export const modelVersion = "batteryland.cycle.v1"

/** Observation must end before a known EOL and cannot use more records than were collected. */
export function observationLimit(records: number | null, eol: number | null, rawLimit: number | null) {
  return Math.max(0, Math.min(records ?? 0, rawLimit ?? Infinity, eol === null ? Infinity : Math.ceil(eol) - 1))
}

const value = { type: "number" } as const
const error = { type: "number", minimum: 0 } as const
const optionalError = { type: ["number", "null"], minimum: 0 } as const
const count = { type: "integer", minimum: 1 } as const
const bound = { type: ["number", "null"] } as const

const clientSchema = {
  type: "object",
  additionalProperties: false,
  required: ["client", "loss", "localMAE", "training", "validation", "test"],
  properties: {
    client: { type: "integer", minimum: 1, maximum: 8 },
    loss: error,
    localMAE: error,
    training: error,
    validation: optionalError,
    test: optionalError,
  },
} as const

export const trainingEventSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "epoch", "client", "offset", "predictions"],
      properties: {
        kind: { const: "holdout" },
        epoch: count,
        client: { type: "integer", minimum: 1, maximum: 8 },
        offset: { type: "integer", minimum: 0 },
        predictions: { type: "array", minItems: 1, maxItems: 96, items: value },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "parameters", "mean", "scale"],
      properties: {
        kind: { const: "started" },
        parameters: count,
        mean: value,
        scale: { type: "number", exclusiveMinimum: 0 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "epoch", "headOnly", "trainable"],
      properties: {
        kind: { const: "phase" },
        epoch: count,
        headOnly: { type: "boolean" },
        trainable: count,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "epoch", "batch", "loss"],
      properties: { kind: { const: "batch" }, epoch: count, batch: count, loss: error },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "epoch", "loss", "training", "validation"],
      // deeplatform 的训练任务每轮只记录损失，训练集 MAE 为 null
      properties: {
        kind: { const: "epoch" },
        monitor: error,
        clients: { type: "array", items: clientSchema, maxItems: 8 },
        epoch: count,
        loss: error,
        training: optionalError,
        validation: optionalError,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "bestEpoch"],
      properties: { kind: { const: "evaluating" }, bestEpoch: { type: "integer", minimum: 0 } },
    },
  ],
} as const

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

export type TrainingPacket = FromSchema<typeof trainingEventSchema>
export type TrainingEvent = Exclude<TrainingPacket, { kind: "holdout" }>
export type Epoch = Omit<Extract<TrainingEvent, { kind: "epoch" }>, "kind" | "clients">
export type ClientRound = FromSchema<typeof clientSchema> & { epoch: number }
export type Prediction = FromSchema<typeof predictionSchema>[number]
