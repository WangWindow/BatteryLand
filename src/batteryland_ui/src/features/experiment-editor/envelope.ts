import type { FederatedSplitGenerate, TrainingTask } from "../../api/types"
import { isRecord } from "../../lib/record"
import type { ExperimentEnvelope, JsonSchema } from "./schema-model"

/**
 * Draft-7 traversal for the platform-owned experiment envelope.  The federated
 * settings schema arrives on the federated task descriptor; this module only
 * reads that declaration and never carries a second copy of its rules.
 */

export type SchemaIssue = {
  path: string[]
  kind: "missing" | "invalid"
  message: string
}

export function taskEnvelope(tasks: TrainingTask[], taskType: string): JsonSchema | null {
  const key = taskType.trim().toLowerCase()
  if (!key) return null
  const task = tasks.find((item) => item.type.trim().toLowerCase() === key)
  const declared = task?.envelope
  return isRecord(declared) ? (declared as JsonSchema) : null
}

export function federatedSettingsSchema(tasks: TrainingTask[], taskType: string): JsonSchema | null {
  const envelope = taskEnvelope(tasks, taskType)
  const federated = envelope?.properties?.federated
  return federated ? federated : null
}

/** Resolve one mapping path inside a JSON Schema (properties only). */
export function schemaAtPath(schema: JsonSchema | null | undefined, path: string[]): JsonSchema | undefined {
  let current: JsonSchema | undefined = schema ?? undefined
  for (const key of path) {
    current = current?.properties?.[key]
    if (!current) return undefined
  }
  return current
}

export function schemaDescription(schema: JsonSchema | null | undefined): string {
  return typeof schema?.description === "string" ? schema.description : ""
}

export function schemaRequired(schema: JsonSchema | null | undefined): string[] {
  return Array.isArray(schema?.required) ? schema.required.filter((key) => typeof key === "string") : []
}

export function schemaProperties(schema: JsonSchema | null | undefined): Array<[string, JsonSchema]> {
  return Object.entries(schema?.properties ?? {}) as Array<[string, JsonSchema]>
}

export function schemaEnum(schema: JsonSchema | null | undefined): string[] {
  if (!Array.isArray(schema?.enum)) return []
  return schema.enum.map((value) => String(value))
}

function typeNames(schema: JsonSchema | null | undefined): string[] {
  if (!schema?.type) return []
  return Array.isArray(schema.type) ? schema.type : [schema.type]
}

const typeLabels: Record<string, string> = {
  object: "对象",
  array: "列表",
  string: "字符串",
  number: "数字",
  integer: "整数",
  boolean: "true 或 false",
  null: "null",
}

export function schemaTypeSummary(schema: JsonSchema | null | undefined): string {
  const names = typeNames(schema)
  if (names.length === 0) return ""
  return names.map((name) => typeLabels[name] ?? name).join(" 或 ")
}

function typeMatches(schema: JsonSchema, value: unknown): boolean {
  const names = typeNames(schema)
  if (names.length === 0) return true
  return names.some((name) => {
    switch (name) {
      case "object":
        return isRecord(value)
      case "array":
        return Array.isArray(value)
      case "string":
        return typeof value === "string"
      case "number":
        return typeof value === "number" && Number.isFinite(value)
      case "integer":
        return typeof value === "number" && Number.isInteger(value)
      case "boolean":
        return typeof value === "boolean"
      case "null":
        return value === null
      default:
        return true
    }
  })
}

function pathLabel(path: Array<string | number>): string {
  if (path.length === 0) return "配置"
  let label = ""
  for (const part of path) {
    if (typeof part === "number") label += `[${part}]`
    else label += label ? `.${part}` : part
  }
  return label
}

function appendIssues(
  schema: JsonSchema,
  value: unknown,
  path: Array<string | number>,
  out: SchemaIssue[],
): void {
  if (value === undefined) return
  if (!typeMatches(schema, value)) {
    out.push({
      path: path.map(String),
      kind: "invalid",
      message: `${pathLabel(path)} 需要是${schemaTypeSummary(schema)}。`,
    })
    return
  }
  if (value === null) {
    // null is only legal when the declared type includes it; enum checks below
    // still apply to null values.
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => item === value)) {
    out.push({
      path: path.map(String),
      kind: "invalid",
      message: `${pathLabel(path)} 可选值：${schema.enum.map(String).join("、")}。`,
    })
  }
  if (Object.hasOwn(schema, "const") && schema.const !== value) {
    out.push({
      path: path.map(String),
      kind: "invalid",
      message: `${pathLabel(path)} 需要是 ${String(schema.const)}。`,
    })
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 不能小于 ${schema.minimum}。`,
      })
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 不能大于 ${schema.maximum}。`,
      })
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 需要大于 ${schema.exclusiveMinimum}。`,
      })
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 需要小于 ${schema.exclusiveMaximum}。`,
      })
    }
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && Array.from(value).length < schema.minLength) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 至少需要 ${schema.minLength} 个字符。`,
      })
    }
    if (typeof schema.maxLength === "number" && Array.from(value).length > schema.maxLength) {
      out.push({
        path: path.map(String),
        kind: "invalid",
        message: `${pathLabel(path)} 最多 ${schema.maxLength} 个字符。`,
      })
    }
  }
  if (isRecord(value)) {
    const properties = schema.properties ?? {}
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) {
        out.push({
          path: [...path.map(String), key],
          kind: "missing",
          message: `${pathLabel([...path, key])} 是必填项。`,
        })
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) continue
      appendIssues(child, value[key], [...path, key], out)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(properties, key)) continue
        out.push({
          path: [...path.map(String), key],
          kind: "invalid",
          message: `${pathLabel(path)} 不支持字段 ${key}。`,
        })
      }
    }
  }
  for (const branch of schema.allOf ?? []) {
    if (branch.if) {
      if (!matches(branch.if, value)) continue
      if (branch.then) appendIssues(branch.then, value, path, out)
      continue
    }
    appendIssues(branch, value, path, out)
  }
}

function matches(schema: JsonSchema, value: unknown): boolean {
  const issues: SchemaIssue[] = []
  appendIssues(schema, value, [], issues)
  return issues.length === 0
}

/** Validate one value against the declared subtree. Missing keys become issues. */
export function validateSchema(schema: JsonSchema, value: unknown, path: string[]): SchemaIssue[] {
  const issues: SchemaIssue[] = []
  appendIssues(schema, value, path, issues)
  return issues
}

/** The settings object as the preview endpoint expects it, or null when it is not valid. */
export function federatedPreviewBody(
  settingsSchema: JsonSchema | null,
  envelope: ExperimentEnvelope,
): FederatedSplitGenerate | null {
  if (!settingsSchema || !envelope.hasFederated || !isRecord(envelope.federated)) return null
  if (!envelope.split) return null
  if (validateSchema(settingsSchema, envelope.federated, ["batteryland", "federated"]).length > 0) {
    return null
  }
  const settings = envelope.federated
  const method = typeof settings.method === "string" ? settings.method : ""
  const seed = typeof settings.seed === "number" ? settings.seed : null
  if (!method || seed === null) return null
  const body: FederatedSplitGenerate = {
    name: "",
    base_split_id: envelope.split.id,
    base_split_version: envelope.split.version ?? 1,
    method: method as FederatedSplitGenerate["method"],
    seed,
  }
  if (typeof settings.client_count === "number") body.client_count = settings.client_count
  if (typeof settings.ratio === "number") body.ratio = settings.ratio
  if (typeof settings.alpha === "number") body.alpha = settings.alpha
  return body
}

/** A preview response rendered as one short paragraph for the federated hover. */
export function federatedPreviewSummary(preview: {
  clients: Array<{ name: string; member_count: number }>
  val_count: number
  test_count: number
}): string {
  const clients = preview.clients
    .map((client) => `${client.name} ${client.member_count.toLocaleString("zh-CN")} 个成员`)
    .join("；")
  return `已计算：${clients}。验证集 ${preview.val_count.toLocaleString("zh-CN")} · 测试集 ${preview.test_count.toLocaleString("zh-CN")}。`
}
