import { parseDocument } from "yaml"
import type { CheckpointBundle, Component, Split, TrainingTask } from "../../api/types"
import {
  federatedStrategies,
  fieldDescription,
  strategyDescription,
  strategyFields,
  strategyLabel,
} from "../../lib/federated"
import { isRecord } from "../../lib/record"
import { annotationInfo, parameterDetail, undeclaredRequiredHint } from "./annotations"
import { schemaAtPath, schemaDescription, schemaProperties, schemaRequired, taskEnvelope } from "./envelope"
import {
  type ComponentDescriptor,
  componentEntryKeys,
  componentKey,
  componentTypeOptions,
  configurableParams,
  deviceOptions,
  envelopeKeyDescription,
  envelopeKeyNames,
  findTask,
  injectedParamNames,
  type JsonSchema,
  mateKeys,
  missingRequiredParams,
  parameterDescription,
  parameterRows,
  scopeOptions,
  taskDescriptorSchema,
  taskTypeDetail,
  taskTypeOptions,
} from "./schema-model"
import { yamlScalar } from "./transactions"
import { cursorContext, findPathEntry, scalarRangeAt } from "./yaml-context"

export type CompletionOption = {
  label: string
  detail?: string
  info?: string
  /** One-sentence declaration description for compact discoverability panels. */
  summary?: string
  kind: "scope" | "type" | "task" | "param" | "value" | "key"
  /** A required key whose value still has to be supplied. */
  required?: boolean
  boost?: number
  /** Text inserted in place of the current key/value; defaults to label. */
  insert?: string
  action?: { kind: "bindSplit"; split: Split } | { kind: "bindCheckpoint"; checkpoint: CheckpointBundle }
}

export type CompletionResult = {
  from: number
  to: number
  options: CompletionOption[]
}

export type CompletionCatalog = {
  schema: JsonSchema
  tasks: TrainingTask[]
  components?: Component[]
  componentSchemas: Record<string, ComponentDescriptor>
  splits: Split[]
  checkpoints: CheckpointBundle[]
  devices: string[]
}

function parsedValue(text: string): Record<string, unknown> {
  try {
    const document = parseDocument(text, { strict: false })
    if (document.errors.length > 0) return {}
    const value = document.toJS({ maxAliasCount: 20 }) as unknown
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

function valueAtPath(root: unknown, path: Array<string | number>): unknown {
  let current = root
  for (const part of path) {
    if (Array.isArray(current) && typeof part === "number") current = current[part]
    else if (isRecord(current)) current = current[String(part)]
    else return undefined
  }
  return current
}

function typeAtComponentPath(root: unknown, path: Array<string | number>): string {
  const entry = valueAtPath(root, path)
  return isRecord(entry) && typeof entry.type === "string" ? entry.type.trim() : ""
}

function isComponentPath(path: Array<string | number>, schema: JsonSchema): boolean {
  return typeof path[0] === "string" && scopeOptions(schema).some((item) => item.name === path[0])
}

function valueOptions(
  options: Array<{ label: string; detail?: string; info?: string; boost?: number; insert?: string }>,
  kind: CompletionOption["kind"] = "value",
): CompletionOption[] {
  return options.map((option) => ({ ...option, kind }))
}

function descriptorFor(
  catalog: CompletionCatalog,
  scope: string,
  type: string,
): ComponentDescriptor | undefined {
  return catalog.componentSchemas[componentKey(scope, type)]
}

function taskDescriptor(catalog: CompletionCatalog, type: string): ComponentDescriptor | undefined {
  return taskDescriptorSchema(findTask(catalog.tasks, type))
}

function literalOptions(
  descriptor: ComponentDescriptor | undefined,
  key: string,
  scope: string,
  type: string,
  schema: JsonSchema,
): CompletionOption[] {
  const row = parameterRows(descriptor).find((item) => item.name === key)
  const info = annotationInfo(row?.annotation)
  if (info.literals.length === 0) return []
  const description = scope && type ? parameterDescription(schema, scope, type, key) : ""
  return valueOptions(
    info.literals.map((literal) => ({
      label: literal,
      detail: "可选值",
      info: description,
    })),
  )
}

function parameterKeyOptions(
  descriptor: ComponentDescriptor | undefined,
  existing: Record<string, unknown> | null,
  schema: JsonSchema,
  scope: string,
  type: string,
): CompletionOption[] {
  if (!descriptor) return []
  const injected = injectedParamNames(descriptor)
  const rows = configurableParams(descriptor)
  const rowNames = new Set(rows.map((row) => row.name))
  const required = missingRequiredParams(descriptor, existing)
  const result: CompletionOption[] = []
  for (const name of required) {
    const row = rows.find((item) => item.name === name)
    const description = row ? parameterDescription(schema, scope, type, name) : ""
    result.push({
      label: name,
      detail: row ? parameterDetail(row) || undefined : undeclaredRequiredHint,
      info: [row ? annotationInfo(row.annotation).description : "", description].filter(Boolean).join("\n"),
      summary: firstSentence(description) || undefined,
      kind: "param",
      required: true,
      boost: 2,
      insert: `${name}: `,
    })
  }
  for (const row of rows) {
    if (result.some((option) => option.label === row.name)) continue
    if (existing && Object.hasOwn(existing, row.name)) continue
    const description = parameterDescription(schema, scope, type, row.name)
    result.push({
      label: row.name,
      detail: parameterDetail(row) || undefined,
      info: description,
      summary: firstSentence(description) || undefined,
      kind: "param",
      boost: row.required === true ? 1 : 0,
      insert: `${row.name}: `,
    })
  }
  for (const name of required) {
    if (rowNames.has(name) || injected.has(name)) continue
    if (result.some((option) => option.label === name)) continue
    result.push({
      label: name,
      detail: undeclaredRequiredHint,
      kind: "param",
      required: true,
      boost: 2,
      insert: `${name}: `,
    })
  }
  return result
}

function splitOptions(
  catalog: CompletionCatalog,
  text: string,
  at: "split" | "id" | "version",
): CompletionOption[] {
  const datasetExists = Boolean(
    findPathEntry(text, ["datafactory", "params", "dataset"]) ??
      findPathEntry(text, ["datafactory", 0, "params", "dataset"]),
  )
  const result: CompletionOption[] = []
  for (const split of catalog.splits) {
    const label = at === "version" ? String(split.version) : at === "id" ? split.id : split.name
    result.push({
      label,
      detail: `${split.id} · v${split.version} · ${datasetExists ? "id/version + dataset" : "id/version"}`,
      kind: "value",
      action: { kind: "bindSplit", split },
    })
  }
  return result
}

function checkpointOptions(catalog: CompletionCatalog): CompletionOption[] {
  return catalog.checkpoints.map((bundle) => ({
    label: bundle.id,
    detail: `${bundle.name} · ${bundle.model.type ?? "权重"} · 只写 checkpoint`,
    kind: "value",
    action: { kind: "bindCheckpoint", checkpoint: bundle },
  }))
}

function taskOptions(catalog: CompletionCatalog): CompletionOption[] {
  return taskTypeOptions(catalog.schema, catalog.tasks).map((task) => ({
    label: task.type,
    detail: taskTypeDetail(task),
    info: task.parameters.length
      ? `任务参数来自 /training/tasks：${task.parameters.map((row) => row.name).join(" · ")}`
      : undefined,
    kind: "task",
  }))
}

function taskParameterKeyOptions(
  catalog: CompletionCatalog,
  type: string,
  existing: Record<string, unknown> | null,
): CompletionOption[] {
  const descriptor = taskDescriptor(catalog, type)
  if (!descriptor) return []
  const rows = configurableParams(descriptor)
  const required = missingRequiredParams(descriptor, existing)
  const result: CompletionOption[] = []
  for (const name of required) {
    const row = rows.find((item) => item.name === name)
    result.push({
      label: name,
      detail: row ? parameterDetail(row) || undefined : undeclaredRequiredHint,
      kind: "param",
      required: true,
      boost: 2,
      insert: `${name}: `,
    })
  }
  for (const row of rows) {
    if (result.some((option) => option.label === row.name)) continue
    if (existing && Object.hasOwn(existing, row.name)) continue
    result.push({
      label: row.name,
      detail: parameterDetail(row) || undefined,
      kind: "param",
      insert: `${row.name}: `,
    })
  }
  return result
}

function scopeKeyOptions(catalog: CompletionCatalog): CompletionOption[] {
  return scopeOptions(catalog.schema).map((scope) => ({
    label: scope.name,
    detail: scope.description.split(/[。\n]/)[0] || "组件配置域",
    kind: "scope",
  }))
}

function mateKeyOptions(
  catalog: CompletionCatalog,
  existing: Record<string, unknown> | null,
): CompletionOption[] {
  const required = new Set(mateKeys(catalog.schema))
  const keys = [...required, "device"]
  return keys
    .filter((key) => !(existing && Object.hasOwn(existing, key)))
    .map((key) => ({
      label: key,
      detail: key === "device" ? "计算设备；可选 auto 或资源列表中的 cuda:N" : "运行标识",
      kind: "key",
      required: required.has(key),
      insert: `${key}: `,
    }))
}

function recordAtPath(root: unknown, path: Array<string | number>): Record<string, unknown> | null {
  const value = valueAtPath(root, path)
  return isRecord(value) ? value : null
}

function firstSentence(text: string): string {
  return text.split(/[。\n]/)[0]?.trim() ?? ""
}

function envelopeKeyOptions(
  raw: Record<string, unknown> | null,
  parent: "batteryland" | "split",
  envelope: JsonSchema | null,
): CompletionOption[] {
  if (parent === "split") {
    const keys = [
      { key: "id", detail: "已保存数据划分 ID" },
      { key: "version", detail: "数据划分版本" },
    ]
    return keys
      .filter(({ key }) => !(raw && Object.hasOwn(raw, key)))
      .map(({ key, detail }) => ({ label: key, detail, kind: "key", insert: `${key}: ` }))
  }
  const declared = schemaProperties(envelope ?? undefined)
  const keys =
    declared.length > 0
      ? declared.map(([key, schema]) => ({
          key,
          detail: firstSentence(schemaDescription(schema)) || envelopeKeyDescription(key),
          info: schemaDescription(schema) || undefined,
        }))
      : envelopeKeyNames.map((key) => ({ key, detail: envelopeKeyDescription(key), info: undefined }))
  return keys
    .filter(({ key }) => !(raw && Object.hasOwn(raw, key)))
    .map(({ key, detail, info }) => ({ label: key, detail, info, kind: "key", insert: `${key}: ` }))
}

function federatedKeyOptions(
  raw: Record<string, unknown> | null,
  settingsSchema: JsonSchema,
): CompletionOption[] {
  const required = new Set(schemaRequired(settingsSchema))
  return schemaProperties(settingsSchema)
    .filter(([key]) => !(raw && Object.hasOwn(raw, key)))
    .map(([key, schema]) => ({
      label: key,
      detail: firstSentence(schemaDescription(schema)) || (required.has(key) ? "必填设置" : "房间设置"),
      info: schemaDescription(schema) || undefined,
      kind: "key" as const,
      required: required.has(key),
      boost: required.has(key) ? 2 : 0,
      insert: `${key}: `,
    }))
}

function federatedStrategyKeyOptions(settingsSchema: JsonSchema): Array<[string, JsonSchema]> {
  const declared = schemaAtPath(settingsSchema, ["strategy"])
  const properties = schemaProperties(declared)
  if (properties.length > 0) return properties
  return [
    ["name", { type: "string", description: "聚合策略名称；来自训练任务的策略列表。" }],
    ["parameters", { type: "object", description: "聚合策略参数；来自所选策略的参数声明。" }],
  ]
}

function federatedStrategyNameOptions(catalog: CompletionCatalog, taskType: string): CompletionOption[] {
  return federatedStrategies(findTask(catalog.tasks, taskType)).map((strategy) => ({
    label: strategy.name,
    detail: strategyLabel(strategy.name),
    info: strategyDescription(strategy.name, strategy) ?? undefined,
    kind: "value",
  }))
}

function strategyFieldDetail(field: ReturnType<typeof strategyFields>[number], strategyName: string): string {
  const parts: string[] = []
  if (field.required) parts.push("必填")
  parts.push(
    field.kind === "integer"
      ? "整数"
      : field.kind === "number"
        ? "数字"
        : field.kind === "boolean"
          ? "true 或 false"
          : "字符串",
  )
  if (field.minimum !== null && field.maximum !== null) parts.push(`${field.minimum}–${field.maximum}`)
  else if (field.minimum !== null) parts.push(`≥ ${field.minimum}`)
  else if (field.maximum !== null) parts.push(`≤ ${field.maximum}`)
  const description = fieldDescription(strategyName, field)
  if (description) parts.push(firstSentence(description))
  return parts.join(" · ")
}

function federatedStrategyParameterKeyOptions(
  catalog: CompletionCatalog,
  taskType: string,
  strategyName: string,
  existing: Record<string, unknown> | null,
): CompletionOption[] {
  const strategy = federatedStrategies(findTask(catalog.tasks, taskType)).find(
    (item) => item.name.toLowerCase() === strategyName.toLowerCase(),
  )
  return strategyFields(strategy)
    .filter((field) => !(existing && Object.hasOwn(existing, field.name)))
    .map((field) => ({
      label: field.name,
      detail: strategyFieldDetail(field, strategyName),
      info: fieldDescription(strategyName, field) ?? undefined,
      kind: "param" as const,
      required: field.required,
      boost: field.required ? 2 : 0,
      insert: `${field.name}: `,
    }))
}

function federatedStrategyParameterValueOptions(
  catalog: CompletionCatalog,
  taskType: string,
  strategyName: string,
  name: string,
): CompletionOption[] {
  const strategy = federatedStrategies(findTask(catalog.tasks, taskType)).find(
    (item) => item.name.toLowerCase() === strategyName.toLowerCase(),
  )
  const field = strategyFields(strategy).find((item) => item.name === name)
  return (field?.values ?? []).map((value) => ({
    label: value,
    detail: "可选值",
    info: field ? (fieldDescription(strategyName, field) ?? undefined) : undefined,
    kind: "value" as const,
  }))
}

function componentEntryKeyOptions(
  catalog: CompletionCatalog,
  scope: string,
  existing: Record<string, unknown> | null,
): CompletionOption[] {
  return componentEntryKeys(catalog.schema, scope)
    .filter((key) => !(existing && Object.hasOwn(existing, key)))
    .map((key) => ({
      label: key,
      detail:
        key === "type"
          ? "组件类型"
          : key === "name"
            ? "实例名称，供 @引用 使用"
            : key === "params"
              ? "构造参数"
              : key,
      kind: "key",
      insert: `${key}: `,
    }))
}

/**
 * Candidates at the cursor.  Unknown positions return null rather than a
 * locally invented fallback list.
 */
export function completionAt(
  text: string,
  position: number,
  catalog: CompletionCatalog,
): CompletionResult | null {
  const context = cursorContext(text, position)
  const path = context.path
  const root = parsedValue(text)
  const token = context.token
  const atKey = context.atKey
  const first = path[0]
  const taskType = isRecord(root.task) && typeof root.task.type === "string" ? root.task.type.trim() : ""
  const envelope = taskEnvelope(catalog.tasks, taskType)
  const settingsSchema = envelope?.properties?.federated
  const federatedTask = findTask(catalog.tasks, taskType)?.kind === "federated"

  if (atKey) {
    if (path.length === 0) {
      return { from: token.keyStart, to: position, options: scopeKeyOptions(catalog) }
    }
    if (typeof first === "string" && first === "batteryland") {
      if (path.length === 1) {
        const raw = isRecord(root.batteryland) ? root.batteryland : null
        return {
          from: token.keyStart,
          to: position,
          options: envelopeKeyOptions(raw, "batteryland", envelope),
        }
      }
      if (path[1] === "split" && path.length === 2) {
        const raw =
          isRecord(root.batteryland) && isRecord(root.batteryland.split) ? root.batteryland.split : null
        return { from: token.keyStart, to: position, options: envelopeKeyOptions(raw, "split", envelope) }
      }
      if (path[1] === "federated" && path.length === 2 && settingsSchema) {
        const raw =
          isRecord(root.batteryland) && isRecord(root.batteryland.federated)
            ? root.batteryland.federated
            : null
        return {
          from: token.keyStart,
          to: position,
          options: federatedKeyOptions(raw, settingsSchema),
        }
      }
      if (path[1] === "federated" && path[2] === "strategy" && path.length === 3 && settingsSchema) {
        const required = new Set(schemaRequired(schemaAtPath(settingsSchema, ["strategy"])))
        const raw = recordAtPath(root, ["batteryland", "federated", "strategy"])
        return {
          from: token.keyStart,
          to: position,
          options: federatedStrategyKeyOptions(settingsSchema)
            .filter(([key]) => !(raw && Object.hasOwn(raw, key)))
            .map(([key, schema]) => ({
              label: key,
              detail:
                firstSentence(schemaDescription(schema)) || (required.has(key) ? "必填设置" : "策略设置"),
              info: schemaDescription(schema) || undefined,
              kind: "key" as const,
              required: required.has(key),
              boost: required.has(key) ? 2 : 0,
              insert: `${key}: `,
            })),
        }
      }
      if (
        path[1] === "federated" &&
        path[2] === "strategy" &&
        path[3] === "parameters" &&
        path.length === 4
      ) {
        const strategy = recordAtPath(root, ["batteryland", "federated", "strategy"])
        const name = strategy && typeof strategy.name === "string" ? strategy.name : ""
        const existing = recordAtPath(root, ["batteryland", "federated", "strategy", "parameters"])
        return {
          from: token.keyStart,
          to: position,
          options: federatedStrategyParameterKeyOptions(catalog, taskType, name, existing),
        }
      }
      return null
    }
    if (first === "mate" && path.length === 1) {
      const raw = isRecord(root.mate) ? root.mate : null
      return { from: token.keyStart, to: position, options: mateKeyOptions(catalog, raw) }
    }
    if (isComponentPath(path.slice(0, 1), catalog.schema)) {
      const scope = String(first)
      if (path.length === 1 || (path.length === 2 && typeof path[1] === "number")) {
        const entry = valueAtPath(root, path)
        return {
          from: token.keyStart,
          to: position,
          options: componentEntryKeyOptions(catalog, scope, isRecord(entry) ? entry : null),
        }
      }
      if (path.length >= 2 && path.at(-1) === "params") {
        const componentPath = path.slice(0, -1)
        const type = typeAtComponentPath(root, componentPath)
        const descriptor = descriptorFor(catalog, scope, type)
        const params = valueAtPath(root, path)
        return {
          from: token.keyStart,
          to: position,
          options: parameterKeyOptions(
            descriptor,
            isRecord(params) ? params : null,
            catalog.schema,
            scope,
            type,
          ),
        }
      }
    }
    if (first === "task") {
      if (path.length === 1) {
        return {
          from: token.keyStart,
          to: position,
          options: componentEntryKeyOptions(catalog, "task", isRecord(root.task) ? root.task : null),
        }
      }
      if (path.length === 2 && path[1] === "params") {
        const task = isRecord(root.task) ? root.task : null
        const type = task && typeof task.type === "string" ? task.type.trim() : ""
        const params = task && isRecord(task.params) ? task.params : null
        return {
          from: token.keyStart,
          to: position,
          options: taskParameterKeyOptions(catalog, type, params),
        }
      }
    }
    return null
  }

  const key = token.key
  if (!key) return null
  const from = scalarRangeAt(text, position)?.from ?? token.valueStart
  const to = scalarRangeAt(text, position)?.to ?? position
  if (first === "task" && path[1] === "type") {
    return { from, to, options: taskOptions(catalog) }
  }
  if (first === "mate" && path[1] === "device") {
    return {
      from,
      to,
      options: valueOptions(
        deviceOptions(catalog.devices).map((device) => ({
          label: device,
          detail: device === "auto" ? "自动选择" : "GPU",
          insert: yamlScalar(device),
        })),
      ),
    }
  }
  if (first === "batteryland") {
    if (path[1] === "split") {
      // A federated experiment names no dataset; each client picks one when it joins.
      if (federatedTask) return null
      const at = path.length === 2 ? "split" : path[2] === "version" ? "version" : "id"
      return { from, to, options: splitOptions(catalog, text, at) }
    }
    if (path[1] === "federated" && path[2] === "strategy" && path[3] === "name") {
      return { from, to, options: federatedStrategyNameOptions(catalog, taskType) }
    }
    if (path[1] === "federated" && path[2] === "strategy" && path[3] === "parameters" && path.length >= 5) {
      const strategy = recordAtPath(root, ["batteryland", "federated", "strategy"])
      const name = strategy && typeof strategy.name === "string" ? strategy.name : ""
      return {
        from,
        to,
        options: federatedStrategyParameterValueOptions(catalog, taskType, name, String(path.at(-1))),
      }
    }
    if (path[1] === "checkpoint") {
      return { from, to, options: checkpointOptions(catalog) }
    }
    return null
  }
  if (isComponentPath([first], catalog.schema) && typeof first === "string") {
    const scope = first
    if (path.at(-1) === "type" && (path.length === 2 || typeof path[1] === "number")) {
      const types = componentTypeOptions(catalog.schema, scope)
      const componentState = (type: string) =>
        catalog.components?.find(
          (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
        )?.state
      return {
        from,
        to,
        options: types.map((option) => {
          const state = componentState(option.type)
          return {
            label: option.type,
            detail:
              state === "disabled"
                ? "已禁用"
                : state === "deleted"
                  ? "已删除"
                  : option.required.length
                    ? `${option.required.length} 项必填`
                    : "组件声明",
            info: option.required.length ? `必填构造参数：${option.required.join(" · ")}` : undefined,
            kind: "type" as const,
            boost: state === "enabled" || !state ? 1 : 0,
          }
        }),
      }
    }
    if (path.length >= 3 && path.at(-2) === "params") {
      const componentPath = path.slice(0, -2)
      const type = typeAtComponentPath(root, componentPath)
      const descriptor = descriptorFor(catalog, scope, type)
      return {
        from,
        to,
        options: literalOptions(descriptor, String(path.at(-1)), scope, type, catalog.schema),
      }
    }
  }
  if (first === "task" && path.length >= 3 && path.at(-2) === "params") {
    const type = isRecord(root.task) && typeof root.task.type === "string" ? root.task.type.trim() : ""
    const descriptor = taskDescriptor(catalog, type)
    return {
      from,
      to,
      options: literalOptions(descriptor, String(path.at(-1)), "", "", catalog.schema),
    }
  }
  return null
}
