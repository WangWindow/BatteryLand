import { parseDocument } from "yaml"
import type { TrainingTask } from "../../api/types"
import { isRecord } from "../../lib/record"

/**
 * Draft-7 traversal for the provider configuration schema.  The schema is the
 * only source for scopes, component types and container requirements; the
 * component endpoint supplies constructor parameters for a type once it is
 * actually present in the document.
 */

export type JsonSchema = {
  $schema?: string
  $ref?: string
  type?: string | string[]
  title?: string
  description?: string
  default?: unknown
  const?: unknown
  enum?: unknown[]
  properties?: Record<string, JsonSchema>
  patternProperties?: Record<string, JsonSchema>
  definitions?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  oneOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  allOf?: JsonSchema[]
  if?: JsonSchema
  then?: JsonSchema
  else?: JsonSchema
  items?: JsonSchema
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  not?: unknown
}

export type ParameterDescriptor = {
  name: string
  kind?: string
  annotation?: string | null
  required?: boolean
  has_default?: boolean
  default?: unknown
  default_serializable?: boolean
  default_repr?: string
  configurable?: boolean
}

export type ComponentDescriptor = {
  scope?: string
  type?: string
  params?: ParameterDescriptor[]
  required?: string[]
  defaults?: Record<string, unknown>
  injected_params?: Array<{ name?: string; source?: string }>
  accepts_extra_params?: boolean
  configurable?: boolean
  issues?: string[]
}

export type ComponentTypeOption = {
  type: string
  description: string
  required: string[]
  configurable: boolean
}

export type TaskTypeOption = {
  type: string
  kind: TrainingTask["kind"]
  requiresCheckpoint: boolean
  evaluationOnly: boolean
  required: string[]
  parameters: ParameterDescriptor[]
  acceptsExtraParams: boolean
}

export type ExperimentEnvelope = {
  name: string
  split: { id: string; version: number | null } | null
  /** True when the YAML has a `batteryland.split` key, even of the wrong shape. */
  hasSplit: boolean
  federated: Record<string, unknown> | null
  /** True when the YAML has a `batteryland.federated` key, even of the wrong shape. */
  hasFederated: boolean
  checkpoint: string
  taskType: string
}

const envelopeKeys = ["name", "split", "federated", "checkpoint"] as const

export function envelopeKeyDescription(key: string): string {
  switch (key) {
    case "name":
      return "实验名称；保存时写入实验记录"
    case "split":
      return "普通数据划分引用（id 与 version）"
    case "federated":
      return "服务端房间设置：聚合策略、轮数和需要加入的客户端数量"
    case "checkpoint":
      return "源模型权重 ID"
    default:
      return key
  }
}

export const envelopeKeyNames = envelopeKeys

/** Decode a local JSON pointer such as `#/definitions/component:model`. */
export function decodeRef(ref: string): string[] {
  if (!ref.startsWith("#/")) return []
  return ref
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
}

export function resolveRef(schema: JsonSchema, ref: string | undefined): JsonSchema {
  if (!ref) return {}
  const path = decodeRef(ref)
  let value: unknown = schema
  for (const part of path) {
    if (!isRecord(value)) return {}
    value = value[part]
  }
  return isRecord(value) ? (value as JsonSchema) : {}
}

/** The effective oneOf entries for a schema node, following one local $ref. */
export function resolveAlternatives(schema: JsonSchema, node: JsonSchema | undefined): JsonSchema[] {
  if (!node) return []
  if (node.oneOf) return node.oneOf.map((item) => (item.$ref ? resolveRef(schema, item.$ref) : item))
  if (node.anyOf) {
    return node.anyOf.flatMap((item) => {
      const resolved = item.$ref ? resolveRef(schema, item.$ref) : item
      if (resolved.oneOf) {
        return resolved.oneOf.map((choice) => (choice.$ref ? resolveRef(schema, choice.$ref) : choice))
      }
      if (resolved.anyOf) {
        return resolved.anyOf.map((choice) => (choice.$ref ? resolveRef(schema, choice.$ref) : choice))
      }
      return [resolved]
    })
  }
  if (node.$ref) return resolveAlternatives(schema, resolveRef(schema, node.$ref))
  return [node]
}

function defaultValue(schema: JsonSchema | undefined): unknown {
  return schema && Object.hasOwn(schema, "default") ? schema.default : undefined
}

/** Component types declared for a scope, in schema order. */
export function componentTypeOptions(schema: JsonSchema, scope: string): ComponentTypeOption[] {
  const definition = resolveRef(schema, schema.definitions ? `#/definitions/component:${scope}` : undefined)
  const choices = definition.oneOf ?? []
  return choices.flatMap((choice) => {
    const resolved = choice.$ref ? resolveRef(schema, choice.$ref) : choice
    const typeSchema = resolved.properties?.type
    const type =
      (typeof defaultValue(typeSchema) === "string" && (defaultValue(typeSchema) as string)) ||
      resolved.title ||
      ""
    if (!type) return []
    const params = resolved.properties?.params
    return [
      {
        type,
        description: resolved.description ?? typeSchema?.description ?? "",
        required: params?.required ?? [],
        configurable: resolved.not === undefined,
      },
    ]
  })
}

/** Root scopes declared by the schema, excluding the platform-owned sections. */
export function scopeOptions(schema: JsonSchema): Array<{ name: string; description: string }> {
  const names = new Set(Object.keys(schema.properties ?? {}))
  for (const pattern of Object.keys(schema.patternProperties ?? {})) {
    const name = scopeFromPattern(pattern)
    if (name) names.add(name)
  }
  return [...names]
    .filter((name) => name !== "mate" && name !== "task")
    .map((name) => ({ name, description: schema.properties?.[name]?.description ?? "" }))
}

/** The seed, experiment, … keys required by `mate` plus the platform device key. */
export function mateKeys(schema: JsonSchema): string[] {
  const mate = schema.properties?.mate
  return mate?.required ?? []
}

/** Component-entry structural keys from the declared type schema. */
export function componentDefinition(schema: JsonSchema, scope: string, type: string): JsonSchema | undefined {
  const definition = resolveRef(schema, schema.definitions ? `#/definitions/component:${scope}` : undefined)
  const key = type.trim().toLowerCase()
  return (definition.oneOf ?? [])
    .map((choice) => (choice.$ref ? resolveRef(schema, choice.$ref) : choice))
    .find((choice) => {
      const typeSchema = choice.properties?.type
      const declared =
        typeof defaultValue(typeSchema) === "string" ? (defaultValue(typeSchema) as string) : choice.title
      return declared?.toLowerCase() === key
    })
}

export function parameterDescription(schema: JsonSchema, scope: string, type: string, name: string): string {
  return componentDefinition(schema, scope, type)?.properties?.params?.properties?.[name]?.description ?? ""
}

export function componentEntryKeys(schema: JsonSchema, scope: string): string[] {
  const definition = resolveRef(schema, schema.definitions ? `#/definitions/component:${scope}` : undefined)
  const first = definition.oneOf?.[0]
  if (!first) return []
  const resolved = first.$ref ? resolveRef(schema, first.$ref) : first
  return Object.keys(resolved.properties ?? {})
}

function scopeFromPattern(pattern: string): string | null {
  // `_name_pattern` emits e.g. `^[mM][oO][dD][eE][lL]$(?![\s\S])`.
  if (!pattern.startsWith("^")) return null
  const end = pattern.indexOf("$")
  if (end < 0) return null
  const source = pattern.slice(1, end)
  let name = ""
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === "\\") {
      const next = source[index + 1]
      if (!next || !/[A-Za-z0-9_-]/.test(next)) return null
      name += next
      index += 1
      continue
    }
    if (character === "[") {
      const pair = /^\[([A-Za-z])([A-Za-z])\]/.exec(source.slice(index))
      if (!pair || pair[1].toLowerCase() !== pair[2].toLowerCase()) return null
      name += pair[1].toLowerCase()
      index += pair[0].length - 1
      continue
    }
    if (!/[A-Za-z0-9_-]/.test(character)) return null
    name += character
  }
  return name || null
}

/**
 * The new-experiment document.  `batteryland` and (for an ordinary experiment)
 * its empty split binding are platform envelope rules; a federated experiment
 * names no dataset, so its skeleton omits the split.  `mate` and `task` come
 * from the Draft-7 root requirements.  Nothing else is injected.
 */
export function skeletonFromSchema(schema: JsonSchema, federated = false): string {
  const lines: string[] = ["batteryland:", '  name: ""']
  if (!federated) lines.push("  split:", "    id:", "    version:")
  const required = schema.required ?? []
  if (required.includes("mate")) {
    lines.push("mate:")
    for (const key of mateKeys(schema)) {
      lines.push(`  ${key}:`)
    }
    lines.push("  device: auto")
  }
  if (required.includes("task")) {
    lines.push("task:")
    lines.push("  type:")
  }
  return `${lines.join("\n")}\n`
}

/** Read-only envelope parsing (no re-serialisation). */
export function readEnvelope(text: string): ExperimentEnvelope {
  const empty: ExperimentEnvelope = {
    name: "",
    split: null,
    hasSplit: false,
    federated: null,
    hasFederated: false,
    checkpoint: "",
    taskType: "",
  }
  if (!text.trim()) return empty
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return empty
    const value = document.toJS({ maxAliasCount: 100 }) as unknown
    if (!isRecord(value)) return empty
    const raw = isRecord(value.batteryland) ? value.batteryland : {}
    const splitValue = isRecord(raw.split) ? raw.split : null
    const split =
      splitValue && typeof splitValue.id === "string" && splitValue.id.trim()
        ? {
            id: splitValue.id.trim(),
            version:
              typeof splitValue.version === "number" && Number.isInteger(splitValue.version)
                ? splitValue.version
                : null,
          }
        : null
    return {
      name: typeof raw.name === "string" ? raw.name : "",
      split,
      hasSplit: raw.split !== undefined,
      federated: isRecord(raw.federated) ? raw.federated : null,
      hasFederated: raw.federated !== undefined,
      checkpoint: typeof raw.checkpoint === "string" ? raw.checkpoint.trim() : "",
      taskType: isRecord(value.task) && typeof value.task.type === "string" ? value.task.type.trim() : "",
    }
  } catch {
    return empty
  }
}

/** (scope, type) pairs present in the document, so their schemas can be fetched lazily. */
export function collectComponentPairs(text: string): Array<[string, string]> {
  if (!text.trim()) return []
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return []
    const value = document.toJS({ maxAliasCount: 100 }) as unknown
    if (!isRecord(value)) return []
    const pairs = new Map<string, [string, string]>()
    for (const scope of Object.keys(value)) {
      if (scope === "batteryland" || scope === "mate" || scope === "task") continue
      const raw = value[scope]
      for (const entry of Array.isArray(raw) ? raw : [raw]) {
        if (isRecord(entry) && typeof entry.type === "string" && entry.type.trim()) {
          const type = entry.type.trim()
          pairs.set(componentKey(scope, type), [scope, type])
        }
      }
    }
    return [...pairs.values()]
  } catch {
    return []
  }
}

export function parameterRows(descriptor: ComponentDescriptor | undefined): ParameterDescriptor[] {
  if (!descriptor || !Array.isArray(descriptor.params)) return []
  return descriptor.params.filter(
    (row): row is ParameterDescriptor => isRecord(row) && typeof row.name === "string",
  )
}

function requiredNames(descriptor: ComponentDescriptor | undefined): string[] {
  if (!descriptor) return []
  const declared = Array.isArray(descriptor.required) ? descriptor.required : []
  const fromRows = parameterRows(descriptor)
    .filter((row) => row.required === true)
    .map((row) => row.name)
  return [...new Set([...declared, ...fromRows])]
}

export function injectedParamNames(descriptor: ComponentDescriptor | undefined): Set<string> {
  const names = new Set<string>()
  for (const item of descriptor?.injected_params ?? []) {
    if (typeof item.name === "string") names.add(item.name)
  }
  names.add("context")
  names.add("hook_manager")
  return names
}

export function configurableParams(descriptor: ComponentDescriptor | undefined): ParameterDescriptor[] {
  return parameterRows(descriptor).filter((row) => row.configurable !== false)
}

/** Required constructor parameters that are absent from the current params map. */
export function missingRequiredParams(
  descriptor: ComponentDescriptor | undefined,
  params: Record<string, unknown> | null | undefined,
): string[] {
  const injected = injectedParamNames(descriptor)
  return requiredNames(descriptor).filter(
    (name) => !injected.has(name) && !(params && Object.hasOwn(params, name)),
  )
}

export function declaredParamNames(descriptor: ComponentDescriptor | undefined): Set<string> {
  return new Set(configurableParams(descriptor).map((row) => row.name))
}

/** The parameters a component schema may accept beyond the declared ones. */
export function acceptsExtraParams(descriptor: ComponentDescriptor | undefined): boolean {
  return descriptor?.accepts_extra_params === true
}

/** Task descriptor `schema` is the same constructor descriptor used by components. */
export function taskDescriptorSchema(task: TrainingTask | undefined): ComponentDescriptor | undefined {
  if (!task || !isRecord(task.schema)) return undefined
  return task.schema as ComponentDescriptor
}

export function taskTypeOptions(schema: JsonSchema, tasks: TrainingTask[]): TaskTypeOption[] {
  const declared = new Set(componentTypeOptions(schema, "task").map((item) => item.type.toLowerCase()))
  return (
    tasks
      // The federated task is registered in-process rather than by the provider
      // structure, so it is offered even when the task declaration omits it.
      .filter((task) => declared.has(task.type.toLowerCase()) || task.kind === "federated")
      .map((task) => {
        const descriptor = taskDescriptorSchema(task)
        return {
          type: task.type,
          kind: task.kind,
          requiresCheckpoint: task.requires_checkpoint,
          evaluationOnly: task.evaluation_only,
          required: descriptor?.required ?? [],
          parameters: parameterRows(descriptor),
          acceptsExtraParams: descriptor?.accepts_extra_params === true,
        }
      })
  )
}

export function taskTypeDetail(task: TaskTypeOption): string {
  const parts: string[] = []
  parts.push(
    task.kind === "train"
      ? "训练"
      : task.kind === "finetune"
        ? "微调"
        : task.kind === "evaluate"
          ? "评估"
          : "联邦训练",
  )
  if (task.evaluationOnly) parts.push("仅评估")
  if (task.requiresCheckpoint) parts.push("需权重")
  return parts.join(" · ")
}

export function findTask(tasks: TrainingTask[], type: string): TrainingTask | undefined {
  const key = type.trim().toLowerCase()
  return tasks.find((task) => task.type.trim().toLowerCase() === key)
}

/** Select the task a legacy `?task=` token refers to without naming provider tasks. */
export function taskForDeepLink(tasks: TrainingTask[], value: string): TrainingTask | undefined {
  const token = value.trim().toLowerCase()
  if (!token) return undefined
  const exact = findTask(tasks, token)
  if (exact) return exact
  const kind =
    token === "run"
      ? "train"
      : token === "finetune" || token === "evaluate" || token === "federated"
        ? token
        : ""
  if (!kind) return undefined
  return tasks.find((task) => task.kind === kind)
}

/**
 * Whether the editor is working on a federated experiment. The document decides
 * once a task type is present or the workspace is ready; before that, the
 * `?task=federated` deep link keeps the page context stable while declarations
 * and the skeleton load.
 */
export function isFederatedEditor(
  tasks: TrainingTask[],
  context: { taskType: string; taskParam: string; documentReady: boolean },
): boolean {
  const selected = findTask(tasks, context.taskType)
  if (selected) return selected.kind === "federated"
  if (context.documentReady) return false
  return taskForDeepLink(tasks, context.taskParam)?.kind === "federated"
}

export function deviceOptions(devices: string[]): string[] {
  return ["auto", ...devices]
}

export function componentKey(scope: string, type: string): string {
  return `${scope.trim().toLowerCase()}\u0000${type.trim().toLowerCase()}`
}
