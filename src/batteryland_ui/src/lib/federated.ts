import type { TrainingTask } from "../api/types"
import { isRecord } from "./record"

/**
 * The federated side of the experiment editor: the strategy list and each
 * strategy's parameters come from the training task descriptor the provider
 * declares.  The room itself belongs to the server and is read from the
 * federated-clients endpoints; this module never partitions a dataset.
 */

export type FederatedStrategy = NonNullable<TrainingTask["federated"]>["strategies"][number]

export type FederatedField = {
  name: string
  kind: "number" | "integer" | "string" | "boolean"
  required: boolean
  description: string | null
  minimum: number | null
  maximum: number | null
  values: string[]
}

/** Short Chinese labels for the strategies this provider currently ships. */
const strategyLabels: Record<string, string> = {
  fedavg: "联邦平均（FedAvg）",
  fedprox: "近端联邦平均（FedProx）",
}

const strategyDescriptions: Record<string, string> = {
  fedavg: "各客户端本地训练后，按样本数加权平均模型。",
  fedprox: "本地训练时加入向全局模型靠拢的惩罚项，强度由 mu 控制。",
}

const fieldDescriptions: Record<string, string> = {
  "fedprox.mu": "向全局模型靠拢的惩罚强度；0 等同于不约束。",
}

export function federatedTask(tasks: TrainingTask[] | undefined): TrainingTask | undefined {
  return tasks?.find((task) => task.kind === "federated")
}

export function federatedStrategies(task: TrainingTask | undefined): FederatedStrategy[] {
  return task?.federated?.strategies ?? []
}

export function strategyLabel(name: string): string {
  return strategyLabels[name.toLowerCase()] ?? name
}

export function strategyDescription(name: string, strategy?: FederatedStrategy): string | null {
  return strategyDescriptions[name.toLowerCase()] ?? (strategy?.description || null)
}

/** A Chinese hint for a known parameter, else the schema's own description. */
export function fieldDescription(strategyName: string, field: FederatedField): string | null {
  return fieldDescriptions[`${strategyName.toLowerCase()}.${field.name}`] ?? field.description
}

function schemaField(name: string, schema: unknown): FederatedField | null {
  if (!isRecord(schema)) return null
  const declared = typeof schema.type === "string" ? schema.type : "string"
  const kind = declared === "number" || declared === "integer" || declared === "boolean" ? declared : "string"
  return {
    name,
    kind,
    required: false,
    description: typeof schema.description === "string" ? schema.description : null,
    minimum: typeof schema.minimum === "number" ? schema.minimum : null,
    maximum: typeof schema.maximum === "number" ? schema.maximum : null,
    values: Array.isArray(schema.enum) ? schema.enum.map((value) => String(value)) : [],
  }
}

/** The editable parameter fields of one strategy, in the schema's order. */
export function strategyFields(strategy: FederatedStrategy | undefined): FederatedField[] {
  const schema = strategy?.parameters
  if (!isRecord(schema) || !isRecord(schema.properties)) return []
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter((item) => typeof item === "string") : [],
  )
  const fields: FederatedField[] = []
  for (const [name, property] of Object.entries(schema.properties)) {
    const field = schemaField(name, property)
    if (field) fields.push({ ...field, required: required.has(name) })
  }
  return fields
}

export type FederatedMetricValue = { name: string; value: number }

export type FederatedClientMetrics = {
  name: string
  samples: number | null
  loss: number | null
  /** The final model measured by this client on its own validation data. */
  validation: FederatedMetricValue[]
  /** The final model measured by this client on its own test data. */
  test: FederatedMetricValue[]
}

export type FederatedRoundMetrics = {
  round: number | null
  clients: FederatedClientMetrics[]
}

export type FederatedClientsFile = {
  selectionRule: string | null
  best: FederatedRoundMetrics | null
  last: FederatedRoundMetrics | null
}

function metricValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function metricValues(value: unknown): FederatedMetricValue[] {
  if (!isRecord(value)) return []
  const metrics: FederatedMetricValue[] = []
  for (const [name, raw] of Object.entries(value)) {
    const number = metricValue(raw)
    if (number !== null) metrics.push({ name, value: number })
  }
  return metrics
}

function clientMetrics(value: unknown): FederatedClientMetrics | null {
  if (!isRecord(value) || typeof value.name !== "string") return null
  const train = isRecord(value.train) ? value.train : {}
  const evaluation = isRecord(value.evaluation) ? value.evaluation : {}
  return {
    name: value.name,
    samples: typeof value.samples === "number" ? value.samples : null,
    loss: metricValue(train.loss),
    validation: metricValues(evaluation.validation),
    test: metricValues(evaluation.test),
  }
}

function roundMetrics(value: unknown): FederatedRoundMetrics | null {
  if (!isRecord(value) || !Array.isArray(value.clients)) return null
  const clients = value.clients
    .map(clientMetrics)
    .filter((item): item is FederatedClientMetrics => item !== null)
  if (!clients.length) return null
  return { round: typeof value.round === "number" ? value.round : null, clients }
}

/** Parse `federated_clients.json`; anything unexpected yields null. */
export function parseFederatedClients(text: string | null | undefined): FederatedClientsFile | null {
  if (!text) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw)) return null
  const rounds = isRecord(raw.rounds) ? raw.rounds : {}
  const best = roundMetrics(rounds.best)
  const last = roundMetrics(rounds.last)
  if (!best && !last) return null
  return {
    selectionRule: typeof raw.selection_rule === "string" ? raw.selection_rule : null,
    best,
    last,
  }
}
