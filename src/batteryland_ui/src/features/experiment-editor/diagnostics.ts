import { parseDocument } from "yaml"
import type { TrainingTask } from "../../api/types"
import { isRecord } from "../../lib/record"
import { annotationInfo } from "./annotations"
import { federatedSettingsSchema, schemaDescription, schemaRequired, validateSchema } from "./envelope"
import {
  acceptsExtraParams,
  type ComponentDescriptor,
  componentKey,
  componentTypeOptions,
  configurableParams,
  declaredParamNames,
  injectedParamNames,
  type JsonSchema,
  missingRequiredParams,
  readEnvelope,
  taskDescriptorSchema,
} from "./schema-model"
import { findPathEntry, lineToken } from "./yaml-context"

export type DiagnosticFix =
  | { kind: "insertParams"; path: Array<string | number>; names: string[] }
  | { kind: "insertFederated"; names: string[] }
  | { kind: "taskType" }
  | { kind: "checkpoint" }
  | { kind: "split" }

export type EditorDiagnostic = {
  from: number
  to: number
  severity: "error" | "warning"
  message: string
  /** Optional explanation rendered inside the lint tooltip. */
  detail?: string
  fix?: DiagnosticFix
}

export type DiagnosticCatalog = {
  schema: JsonSchema
  tasks: TrainingTask[]
  componentSchemas: Record<string, ComponentDescriptor>
}

function rangeAtPath(
  text: string,
  path: Array<string | number>,
  fallback: number,
): { from: number; to: number } {
  const entry = findPathEntry(text, path)
  if (!entry) {
    const safe = Math.min(Math.max(0, fallback), Math.max(0, text.length - 1))
    return { from: safe, to: Math.min(safe + 1, Math.max(1, text.length)) }
  }
  if (entry.token.value.trim() !== "") {
    return { from: entry.token.valueStart, to: entry.token.valueEnd }
  }
  return { from: entry.token.keyStart, to: entry.token.keyEnd }
}

function rootStart(): number {
  return 0
}

function keyRange(text: string, key: string): { from: number; to: number } {
  let lineStart = 0
  while (lineStart <= text.length) {
    const token = lineToken(text, lineStart)
    if (token.indent === 0 && !token.list && token.key === key) {
      return { from: token.keyStart, to: token.keyEnd }
    }
    if (token.lineEnd >= text.length) break
    lineStart = token.lineEnd + 1
  }
  return { from: 0, to: Math.min(1, Math.max(1, text.length)) }
}

function scopeDeclared(schema: JsonSchema, name: string): boolean {
  if (schema.properties && Object.hasOwn(schema.properties, name)) return true
  for (const pattern of Object.keys(schema.patternProperties ?? {})) {
    try {
      if (new RegExp(pattern).test(name)) return true
    } catch {
      // Ignore malformed patterns from an older provider schema.
    }
  }
  return false
}

function componentEntries(
  value: unknown,
): Array<{ path: Array<string | number>; entry: Record<string, unknown> }> {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => (isRecord(item) ? [{ path: [index], entry: item }] : []))
  }
  if (isRecord(value)) return [{ path: [], entry: value }]
  return []
}

function effectiveName(entry: Record<string, unknown>, scope: string, repeated: boolean): string {
  if (typeof entry.name === "string" && entry.name.trim()) return entry.name.trim()
  const type = typeof entry.type === "string" ? entry.type.trim() : ""
  return repeated ? type || scope : scope
}

function walkParamValues(
  value: unknown,
  path: Array<string | number>,
  visit: (value: string, path: Array<string | number>) => void,
): void {
  if (typeof value === "string") {
    visit(value, path)
    return
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walkParamValues(item, [...path, index], visit)
    return
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) walkParamValues(item, [...path, key], visit)
  }
}

function checkValueType(
  text: string,
  path: Array<string | number>,
  value: unknown,
  row: { name: string; annotation?: string | null },
  out: EditorDiagnostic[],
): void {
  if (value === null || value === undefined || value === "") return
  const info = annotationInfo(row.annotation, value)
  let valid = true
  let expected = ""
  if (info.literals.length > 0) {
    valid = typeof value === "string" && info.literals.includes(value)
    expected = `可选值 ${info.literals.join("、")}`
  } else if (info.kind === "integer") {
    valid = typeof value === "number" && Number.isInteger(value)
    expected = "整数"
  } else if (info.kind === "number") {
    valid = typeof value === "number" && Number.isFinite(value)
    expected = "数字"
  } else if (info.kind === "boolean") {
    valid = typeof value === "boolean"
    expected = "true 或 false"
  } else if (info.kind === "json") {
    valid = typeof value === "object"
    expected = "对象或列表"
  }
  if (!valid) {
    const range = rangeAtPath(text, path, 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: `${row.name} 需要是${expected}。`,
    })
  }
}

function componentDiagnostics(
  text: string,
  schema: JsonSchema,
  value: Record<string, unknown>,
  componentSchemas: Record<string, ComponentDescriptor>,
  names: Set<string>,
  out: EditorDiagnostic[],
): void {
  const scopes = Object.keys(value).filter((key) => key !== "batteryland" && key !== "mate" && key !== "task")
  const usedNames = new Set<string>()
  for (const scope of scopes) {
    const path = [scope]
    if (!scopeDeclared(schema, scope)) {
      const range = rangeAtPath(text, path, 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "warning",
        message: `未注册的配置域 ${scope}；服务端校验时不会被识别。`,
      })
      continue
    }
    const raw = value[scope]
    if (!isRecord(raw) && !Array.isArray(raw)) {
      const range = rangeAtPath(text, path, 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: `${scope} 需要是组件字典或组件列表。`,
      })
      continue
    }
    const repeated = Array.isArray(raw)
    const declaredTypes = componentTypeOptions(schema, scope)
    const entries = componentEntries(raw)
    for (const item of entries) {
      const entryPath = [...path, ...item.path]
      const entry = item.entry
      const type = typeof entry.type === "string" ? entry.type.trim() : ""
      const typeRange = rangeAtPath(text, [...entryPath, "type"], 0)
      if (!type) {
        out.push({
          from: typeRange.from,
          to: typeRange.to,
          severity: "warning",
          message: "请选择组件类型。",
        })
      } else {
        const known = declaredTypes.some((option) => option.type.toLowerCase() === type.toLowerCase())
        if (!known) {
          out.push({
            from: typeRange.from,
            to: typeRange.to,
            severity: "warning",
            message: `未注册的组件类型 ${type}；保存前请确认拼写。`,
          })
        }
      }
      const params = isRecord(entry.params) ? entry.params : null
      if (entry.params !== undefined && !isRecord(entry.params)) {
        const range = rangeAtPath(text, [...entryPath, "params"], 0)
        out.push({ from: range.from, to: range.to, severity: "error", message: "params 需要是对象。" })
      }
      const descriptor = type ? componentSchemas[componentKey(scope, type)] : undefined
      if (type && descriptor) {
        const missing = missingRequiredParams(descriptor, params)
        if (missing.length > 0) {
          const range = params ? rangeAtPath(text, [...entryPath, "params"], 0) : typeRange
          out.push({
            from: range.from,
            to: range.to,
            severity: "error",
            message: `${type} 缺少 ${missing.length} 项必填参数`,
            detail: `来自组件声明：${missing.join("、")}。只补键名，不猜参数值。`,
            fix: { kind: "insertParams", path: entryPath, names: missing },
          })
        }
        if (params && !acceptsExtraParams(descriptor)) {
          const declared = declaredParamNames(descriptor)
          const injected = injectedParamNames(descriptor)
          for (const key of Object.keys(params)) {
            if (declared.has(key) || injected.has(key)) continue
            const range = rangeAtPath(text, [...entryPath, "params", key], 0)
            out.push({
              from: range.from,
              to: range.to,
              severity: "warning",
              message: `参数 ${key} 未在 ${type} 的声明中。`,
            })
          }
        }
        const rows = configurableParams(descriptor)
        const byName = new Map(rows.map((row) => [row.name, row]))
        for (const [key, item] of Object.entries(params ?? {})) {
          const row = byName.get(key)
          if (row) checkValueType(text, [...entryPath, "params", key], item, row, out)
        }
      }
      const name = effectiveName(entry, scope, repeated)
      if (usedNames.has(name)) {
        out.push({
          from: typeRange.from,
          to: typeRange.to,
          severity: "error",
          message: `组件名称 ${name} 重复。`,
        })
      }
      usedNames.add(name)
      if (params) {
        walkParamValues(params, [...entryPath, "params"], (value, valuePath) => {
          if (!value.startsWith("@") || value.length === 1) return
          const reference = value.slice(1)
          if (names.has(reference)) return
          const range = rangeAtPath(text, valuePath, 0)
          out.push({
            from: range.from,
            to: range.to,
            severity: "error",
            message: `未定义的 @引用：@${reference}`,
          })
        })
      }
    }
  }
}

function taskDiagnostics(
  text: string,
  tasks: TrainingTask[],
  task: Record<string, unknown>,
  envelope: ReturnType<typeof readEnvelope>,
  out: EditorDiagnostic[],
): void {
  const type = envelope.taskType
  if (!type) return
  const taskType = tasks.find((item) => item.type.toLowerCase() === type.toLowerCase())
  const typeRange = rangeAtPath(text, ["task", "type"], 0)
  if (!taskType) {
    out.push({
      from: typeRange.from,
      to: typeRange.to,
      severity: "warning",
      message: `未注册的任务类型 ${type}；服务端仍会做最终校验。`,
    })
    return
  }
  const descriptor = taskDescriptorSchema(taskType)
  const params = isRecord(task.params) ? task.params : null
  if (task.params !== undefined && !isRecord(task.params)) {
    const range = rangeAtPath(text, ["task", "params"], 0)
    out.push({ from: range.from, to: range.to, severity: "error", message: "task.params 需要是对象。" })
  }
  if (descriptor) {
    const missing = missingRequiredParams(descriptor, params)
    if (missing.length > 0) {
      const range = params ? rangeAtPath(text, ["task", "params"], 0) : typeRange
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: `${type} 缺少 ${missing.length} 项必填参数`,
        detail: `来自任务声明：${missing.join("、")}。只补键名，不猜参数值。`,
        fix: { kind: "insertParams", path: ["task"], names: missing },
      })
    }
    const injected = injectedParamNames(descriptor)
    for (const key of Object.keys(params ?? {})) {
      if (injected.has(key)) {
        const range = rangeAtPath(text, ["task", "params", key], 0)
        out.push({
          from: range.from,
          to: range.to,
          severity: "error",
          message: `${key} 由框架注入，不能写在 task.params 中。`,
        })
      }
    }
    if (params && !acceptsExtraParams(descriptor)) {
      const declared = declaredParamNames(descriptor)
      for (const key of Object.keys(params)) {
        if (declared.has(key) || injected.has(key)) continue
        const range = rangeAtPath(text, ["task", "params", key], 0)
        out.push({
          from: range.from,
          to: range.to,
          severity: "warning",
          message: `参数 ${key} 未在 ${type} 的声明中。`,
        })
      }
    }
    const rows = configurableParams(descriptor)
    const byName = new Map(rows.map((row) => [row.name, row]))
    for (const [key, item] of Object.entries(params ?? {})) {
      const row = byName.get(key)
      if (row) checkValueType(text, ["task", "params", key], item, row, out)
    }
  }
  if (taskType.requires_checkpoint && !envelope.checkpoint) {
    const range = rangeAtPath(text, ["batteryland"], rootStart())
    out.push({
      from: range.from,
      to: range.to,
      severity: "warning",
      message: `${type} 需要 batteryland.checkpoint 源模型 ID。`,
      fix: { kind: "checkpoint" },
    })
  }
  const federated = taskType.kind === "federated"
  if (federated) {
    if (!envelope.split && !envelope.federatedSplit) {
      const range = rangeAtPath(text, ["batteryland"], rootStart())
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: "联邦任务需要 batteryland.split 作为基础划分。",
        fix: { kind: "split" },
      })
    }
  } else if (envelope.federatedSplit) {
    const range = rangeAtPath(text, ["batteryland", "federated_split"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "联邦划分只能用于联邦训练任务。",
    })
  } else if (!envelope.split) {
    const range = rangeAtPath(text, ["batteryland"], rootStart())
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "需要 batteryland.split 数据划分引用。",
      fix: { kind: "split" },
    })
  }
}

/**
 * batteryland.federated checks come from the envelope schema on the federated
 * task descriptor.  Only required-key issues are aggregated into the insert
 * fix; every value issue points at its own key or scalar.
 */
function federatedDiagnostics(
  text: string,
  tasks: TrainingTask[],
  taskKind: string,
  envelope: ReturnType<typeof readEnvelope>,
  out: EditorDiagnostic[],
): void {
  const settingsSchema = federatedSettingsSchema(tasks, envelope.taskType)
  if (taskKind !== "federated") {
    if (envelope.hasFederated) {
      const range = rangeAtPath(text, ["batteryland", "federated"], 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: "batteryland.federated 只能用于联邦训练任务。",
      })
    }
    return
  }
  if (!settingsSchema) return
  if (!envelope.hasFederated) {
    if (!envelope.federatedSplit) {
      const range = rangeAtPath(text, ["batteryland"], rootStart())
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: "联邦任务需要 batteryland.federated 划分设置。",
        detail: `来自任务声明的信封 Schema：${schemaRequired(settingsSchema).join("、")}。只补键名，不填写任何值。`,
        fix: { kind: "insertFederated", names: schemaRequired(settingsSchema) },
      })
    }
    return
  }
  if (envelope.federatedSplit) {
    const range = rangeAtPath(text, ["batteryland", "federated_split"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.federated 与 batteryland.federated_split 只能填写一个。",
    })
  }
  if (!envelope.split) {
    const range = rangeAtPath(text, ["batteryland", "federated"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.federated 需要 batteryland.split 基础划分。",
    })
  }
  const issues = validateSchema(settingsSchema, envelope.federated, ["batteryland", "federated"])
  const missing = issues.filter((issue) => issue.kind === "missing")
  if (missing.length > 0) {
    const range = rangeAtPath(text, ["batteryland", "federated"], 0)
    const names = [...new Set(missing.map((issue) => issue.path.at(-1) ?? "设置"))]
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: `batteryland.federated 缺少必填设置：${names.join("、")}。`,
      detail: `${schemaDescription(settingsSchema)} 只补键名，不填写任何值。`,
      fix: { kind: "insertFederated", names },
    })
  }
  for (const issue of issues) {
    if (issue.kind === "missing") continue
    const range = rangeAtPath(text, issue.path, 0)
    out.push({ from: range.from, to: range.to, severity: "error", message: issue.message })
  }
}

function envelopeDiagnostics(
  text: string,
  root: Record<string, unknown>,
  out: EditorDiagnostic[],
): ReturnType<typeof readEnvelope> {
  const envelope = readEnvelope(text)
  const raw = root.batteryland
  if (!isRecord(raw)) {
    const range = rootStart()
    out.push({
      from: range,
      to: Math.min(range + 1, Math.max(1, text.length)),
      severity: "error",
      message: "缺少 BatteryLand 实验信息；需要 batteryland.name 和数据划分引用。",
    })
    return envelope
  }
  for (const key of Object.keys(raw)) {
    if (!["name", "split", "federated", "federated_split", "checkpoint"].includes(key)) {
      const range = rangeAtPath(text, ["batteryland", key], 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: `batteryland 不支持字段 ${key}。`,
      })
    }
  }
  if (typeof raw.name === "string" && Array.from(raw.name).length > 200) {
    const range = rangeAtPath(text, ["batteryland", "name"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.name 最多 200 个字符。",
    })
  } else if (raw.name !== undefined && typeof raw.name !== "string") {
    const range = rangeAtPath(text, ["batteryland", "name"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.name 需要是字符串。",
    })
  }

  const split = raw.split
  const hasSplit = raw.split !== undefined
  const hasFederated = raw.federated_split !== undefined
  if (hasSplit && !isRecord(split)) {
    const range = rangeAtPath(text, ["batteryland", "split"], 0)
    out.push({ from: range.from, to: range.to, severity: "error", message: "batteryland.split 需要是对象。" })
  } else if (isRecord(split)) {
    for (const key of Object.keys(split)) {
      if (key !== "id" && key !== "version") {
        const range = rangeAtPath(text, ["batteryland", "split", key], 0)
        out.push({
          from: range.from,
          to: range.to,
          severity: "error",
          message: `batteryland.split 不支持字段 ${key}。`,
        })
      }
    }
    const id = typeof split.id === "string" ? split.id.trim() : ""
    const version = split.version
    if (id && (typeof version !== "number" || !Number.isInteger(version) || version < 1)) {
      const range = rangeAtPath(text, ["batteryland", "split", "version"], 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: "batteryland.split.version 需要正整数版本号。",
      })
    }
    if (!id && version !== null && version !== undefined && version !== "") {
      const range = rangeAtPath(text, ["batteryland", "split", "id"], 0)
      out.push({
        from: range.from,
        to: range.to,
        severity: "error",
        message: "batteryland.split.id 需要已保存数据划分的 ID。",
      })
    }
  }
  if (hasSplit && hasFederated) {
    const range = rangeAtPath(text, ["batteryland", "federated_split"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "普通数据划分和联邦划分只能填写一个。",
    })
  }
  if (hasFederated && (typeof raw.federated_split !== "string" || !raw.federated_split.trim())) {
    const range = rangeAtPath(text, ["batteryland", "federated_split"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.federated_split 需要已保存联邦划分的 ID。",
    })
  }
  if (raw.checkpoint !== undefined && (typeof raw.checkpoint !== "string" || !raw.checkpoint.trim())) {
    const range = rangeAtPath(text, ["batteryland", "checkpoint"], 0)
    out.push({
      from: range.from,
      to: range.to,
      severity: "error",
      message: "batteryland.checkpoint 需要源模型权重的 ID。",
    })
  }
  return envelope
}

function deviceDiagnostics(text: string, root: Record<string, unknown>, out: EditorDiagnostic[]): void {
  const mate = isRecord(root.mate) ? root.mate : null
  if (!mate || mate.device === undefined) return
  const raw = mate.device
  const value = typeof raw === "string" ? raw.trim() : ""
  if (value === "auto" || /^cuda:\d+$/.test(value)) return
  const range = rangeAtPath(text, ["mate", "device"], 0)
  out.push({
    from: range.from,
    to: range.to,
    severity: "error",
    message:
      value.toLowerCase() === "cpu"
        ? "mate.device 不能填 cpu：训练需要 GPU，cpu 请求不会分配到设备；请选择 auto 或资源列表中的 cuda:N。"
        : "mate.device 需要是 auto 或资源列表中的 cuda:N。",
  })
}

function envelopeNameDiagnostics(
  text: string,
  envelope: ReturnType<typeof readEnvelope>,
  out: EditorDiagnostic[],
): void {
  const nameEntry = findPathEntry(text, ["batteryland", "name"])
  if (nameEntry && envelope.name.trim()) return
  if (!nameEntry) {
    const range = rangeAtPath(text, ["batteryland"], rootStart())
    out.push({
      from: range.from,
      to: range.to,
      severity: "warning",
      message: "缺少 batteryland.name；保存前需要填写实验名称。",
    })
  }
}

/** All local checks for the current document. */
export function localDiagnostics(text: string, catalog: DiagnosticCatalog): EditorDiagnostic[] {
  const out: EditorDiagnostic[] = []
  if (!text.trim()) return out
  const document = parseDocument(text)
  for (const error of document.errors) {
    const pos = typeof error.pos?.[0] === "number" ? error.pos[0] : 0
    out.push({
      from: Math.min(pos, Math.max(0, text.length - 1)),
      to: Math.min(pos + 1, Math.max(1, text.length)),
      severity: "error",
      message: error.message,
    })
  }
  if (document.errors.length > 0) return out
  const value = document.toJS({ maxAliasCount: 100 }) as unknown
  if (!isRecord(value)) {
    out.push({ from: 0, to: 1, severity: "error", message: "YAML 根节点需要是配置对象。" })
    return out
  }
  const envelope = envelopeDiagnostics(text, value, out)
  envelopeNameDiagnostics(text, envelope, out)
  deviceDiagnostics(text, value, out)
  const names = new Set<string>(["task", "__experiment_path__"])
  for (const key of Object.keys(isRecord(value.mate) ? value.mate : {})) names.add(key)
  for (const scope of Object.keys(value)) {
    if (scope === "batteryland" || scope === "mate" || scope === "task") continue
    const raw = value[scope]
    const repeated = Array.isArray(raw)
    for (const item of componentEntries(raw)) {
      const entry = item.entry
      const name = effectiveName(entry, scope, repeated)
      if (name) names.add(name)
    }
  }
  componentDiagnostics(text, catalog.schema, value, catalog.componentSchemas, names, out)
  if (isRecord(value.task)) {
    taskDiagnostics(text, catalog.tasks, value.task, envelope, out)
  } else if (value.task !== undefined) {
    const range = keyRange(text, "task")
    out.push({ from: range.from, to: range.to, severity: "error", message: "task 需要是对象。" })
  }
  const selectedTask = catalog.tasks.find(
    (task) => task.type.trim().toLowerCase() === envelope.taskType.toLowerCase(),
  )
  federatedDiagnostics(text, catalog.tasks, selectedTask?.kind ?? "", envelope, out)
  const required = catalog.schema.required ?? []
  for (const key of required) {
    if (Object.hasOwn(value, key)) continue
    const range = keyRange(text, key)
    out.push({ from: range.from, to: range.to, severity: "error", message: `缺少 ${key} 配置。` })
  }
  return out
}
