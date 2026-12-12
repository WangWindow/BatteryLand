import type { TrainingTask } from "../api/types"
import { isRecord, nodeify, parseYamlDocument, serializeYaml } from "./config-document"

/**
 * The federated side of the experiment editor.  The strategy list, each
 * strategy's parameters and the task parameter schema all come from the
 * training task descriptor the provider declares; this module only turns them
 * into form state and back into the experiment config.
 */

export type FederatedStrategy = NonNullable<TrainingTask["federated"]>["strategies"][number]

export type FederatedField = {
  name: string
  kind: "number" | "integer" | "string" | "boolean"
  required: boolean
  description: string | null
  minimum: number | null
  maximum: number | null
}

export type FederatedForm = {
  strategy: string
  parameters: Record<string, string>
  rounds: string
  localEpochs: string
}

export type FederatedTaskParams = {
  strategy: { name: string; parameters: Record<string, unknown> }
  rounds: number | string
  local_epochs: number | string
}

export type FederatedClientMetrics = {
  name: string
  samples: number | null
  loss: number | null
  mape: number | null
  acc15: number | null
  rmse: number | null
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

/** Labels for the platform's partition methods, shared by detail summaries. */
export const federatedMethodLabels: Record<string, string> = {
  random: "随机等分",
  by_dataset: "按数据集",
  by_dataset_ratio: "按数据集加比例",
  dirichlet: "Dirichlet 分布",
}

export function federatedMethodLabel(method: string | null | undefined): string {
  if (!method) return "—"
  return federatedMethodLabels[method] ?? method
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

export function defaultFederatedForm(task: TrainingTask | undefined): FederatedForm {
  return {
    strategy: federatedStrategies(task)[0]?.name ?? "",
    parameters: {},
    rounds: "10",
    localEpochs: "1",
  }
}

function fieldText(value: unknown): string {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return String(value)
  }
  if (value === null || value === undefined) return ""
  return JSON.stringify(value)
}

/** Read the form state from an existing config's `task.params`, else defaults. */
export function federatedFormFromConfig(config: unknown, task: TrainingTask | undefined): FederatedForm {
  const fallback = defaultFederatedForm(task)
  if (!isRecord(config) || !isRecord(config.task) || !isRecord(config.task.params)) return fallback
  const params = config.task.params
  const strategy = isRecord(params.strategy) ? params.strategy : null
  const name = typeof strategy?.name === "string" && strategy.name ? strategy.name : fallback.strategy
  const parameters: Record<string, string> = {}
  if (isRecord(strategy?.parameters)) {
    for (const [key, value] of Object.entries(strategy.parameters)) parameters[key] = fieldText(value)
  }
  return {
    strategy: name,
    parameters,
    rounds: fieldText(params.rounds) || fallback.rounds,
    localEpochs: fieldText(params.local_epochs) || fallback.localEpochs,
  }
}

function numericValue(text: string, kind: FederatedField["kind"]): number | string {
  const trimmed = text.trim()
  if (!trimmed) return ""
  if (kind === "integer") return /^\d+$/.test(trimmed) ? Number(trimmed) : text
  if (kind === "number") {
    const value = Number(trimmed)
    return Number.isFinite(value) ? value : text
  }
  return text
}

/** Turn form state into the config's `task.params` object. */
export function federatedTaskParams(
  form: FederatedForm,
  task: TrainingTask | undefined,
): FederatedTaskParams {
  const strategy = federatedStrategies(task).find(
    (item) => item.name.toLowerCase() === form.strategy.toLowerCase(),
  )
  const parameters: Record<string, unknown> = {}
  for (const field of strategyFields(strategy)) {
    const text = form.parameters[field.name]
    if (text === undefined) continue
    if (!text.trim() && !field.required) continue
    parameters[field.name] = numericValue(text, field.kind)
  }
  return {
    strategy: { name: form.strategy, parameters },
    rounds: numericValue(form.rounds, "integer"),
    local_epochs: numericValue(form.localEpochs, "integer"),
  }
}

/**
 * Rewrite only the task node of the draft, keeping everything the user changed
 * elsewhere.  A YAML error leaves the text untouched so the editor can report it.
 */
export function applyFederatedTask(
  text: string,
  form: FederatedForm,
  taskType: string,
  task: TrainingTask | undefined,
): string {
  const parsed = parseYamlDocument(text)
  if (parsed.error || !isRecord(parsed.value)) return text
  const params = federatedTaskParams(form, task)
  const document = parsed.document.clone()
  document.set("task", nodeify(document, { type: taskType, params }))
  // The run forces the framework's epoch count to the local one; keep the
  // visible config truthful instead of showing two unrelated numbers.
  if (isRecord(parsed.value.mate) && typeof params.local_epochs === "number") {
    document.setIn(["mate", "epochs"], params.local_epochs)
  }
  return serializeYaml(document)
}

function metricValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function clientMetrics(value: unknown): FederatedClientMetrics | null {
  if (!isRecord(value) || typeof value.name !== "string") return null
  const evaluation = isRecord(value.evaluation) ? value.evaluation : {}
  const train = isRecord(value.train) ? value.train : {}
  return {
    name: value.name,
    samples: typeof value.samples === "number" ? value.samples : null,
    loss: metricValue(train.loss),
    mape: metricValue(evaluation.mape),
    acc15: metricValue(evaluation.acc15),
    rmse: metricValue(evaluation.rmse),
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
