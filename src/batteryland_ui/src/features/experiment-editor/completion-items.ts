import { parseDocument } from "yaml"
import type { Component, TrainingTask } from "../../api/types"
import { type Data, isRecord, listComponentEntries, scopeNames } from "../../lib/config-document"
import { configTitles } from "../../lib/config-metadata"
import { componentState, taskLabel } from "../../lib/task-support"
import {
  annotationInfo,
  type ParameterSchema,
  parameterCompletionDetail,
  parameterDetail,
} from "./annotations"

/**
 * The completion engine behind the YAML input hints.  Everything here is a
 * pure function over the text before the cursor plus the catalogs, so the
 * popup behaviour can be unit-tested without CodeMirror.
 */

export type CompletionCatalog = {
  components: Component[]
  tasks: TrainingTask[]
  /** Dataset names offered for `datafactory.params.dataset`. */
  datasetNames: string[]
  splits?: Array<{ id: string; version: number; name: string }>
  federatedSplits?: Array<{ id: string; name: string }>
  devices?: string[]
}

export type CompletionKind = "scope" | "type" | "task" | "param" | "value" | "reference" | "key"

export type CompletionOption = {
  label: string
  detail?: string
  info?: string
  kind: CompletionKind
  /** Sort boost; higher sorts first. */
  boost?: number
}

export type CompletionMatch = {
  options: CompletionOption[]
  /** Characters immediately before the cursor that the chosen option replaces. */
  prefixLength: number
}

const topScopes = [
  "batteryland",
  "mate",
  "task",
  "model",
  "datafactory",
  "runtime",
  "optimizers",
  "schedulers",
  "loss",
  "metric",
  "hook",
  "validate",
  "others",
]

const componentScopes = new Set(
  topScopes.filter((scope) => scope !== "batteryland" && scope !== "mate" && scope !== "task"),
)

const mateKeys: Array<{ key: string; detail: string }> = [
  { key: "seed", detail: "随机种子" },
  { key: "epochs", detail: "训练轮数" },
  { key: "lr", detail: "学习率" },
  { key: "experiment", detail: "运行标识" },
  { key: "device", detail: "计算设备" },
]

const componentEntryKeys: Array<{ key: string; detail: string }> = [
  { key: "type", detail: "组件类型" },
  { key: "name", detail: "配置名称，供 @引用 使用" },
  { key: "params", detail: "组件参数" },
]

type LinePart = {
  /** Leading spaces of the raw line. */
  indent: number
  /** Indent counting a `- ` list marker as two columns. */
  effectiveIndent: number
  key: string | null
  value: string | null
  isKeyOnly: boolean
  /** Text after an optional list marker; the key or partial token being typed. */
  body: string
}

function parseLine(line: string): LinePart {
  const indent = line.length - line.trimStart().length
  const trimmed = line.trimStart()
  const hasList = trimmed.startsWith("- ")
  const body = hasList ? trimmed.slice(2) : trimmed
  const kv = /^([A-Za-z_][\w.-]*):(?:[ ]?(.*))?$/.exec(body)
  if (kv) {
    const value = kv[2] ?? ""
    return {
      indent,
      effectiveIndent: indent + (hasList ? 2 : 0),
      key: kv[1],
      value,
      isKeyOnly: value.trim() === "",
      body,
    }
  }
  return {
    indent,
    effectiveIndent: indent + (hasList ? 2 : 0),
    key: null,
    value: null,
    isKeyOnly: false,
    body,
  }
}

type Context = {
  scope: string | null
  scopeIndent: number
  parentKey: string | null
  insideParams: boolean
  componentType: string | null
}

/**
 * Walk the lines before the current one to find the enclosing top-level scope,
 * the direct parent key (`params:` or a component entry) and the component
 * type those parameters belong to.  A pragmatic indentation scan: configs
 * written by this app are block style, which is what the hints target.
 */
function resolveContext(linesBefore: string[], currentIndent: number): Context {
  const context: Context = {
    scope: null,
    scopeIndent: -1,
    parentKey: null,
    insideParams: false,
    componentType: null,
  }
  let scopeLineIndex = -1
  for (let index = linesBefore.length - 1; index >= 0; index -= 1) {
    const part = parseLine(linesBefore[index])
    if (part.indent === 0 && part.key !== null && part.isKeyOnly) {
      context.scope = part.key
      context.scopeIndent = 0
      scopeLineIndex = index
      break
    }
  }
  if (context.scope === null) return context

  let parentIndent = context.scopeIndent + 2
  for (let index = linesBefore.length - 1; index > scopeLineIndex; index -= 1) {
    const part = parseLine(linesBefore[index])
    if (part.indent >= currentIndent && part.indent > part.effectiveIndent) continue
    if (part.indent < currentIndent && part.indent > context.scopeIndent && context.parentKey === null) {
      context.parentKey = part.key
      context.insideParams = part.key === "params"
      parentIndent = part.effectiveIndent
    }
    if (
      context.componentType === null &&
      part.key === "type" &&
      part.value !== null &&
      part.effectiveIndent <= parentIndent
    ) {
      context.componentType = part.value.trim().replace(/^["']|["']$/g, "") || null
    }
  }
  if (context.componentType === null) {
    // Fall back to the nearest `type:` inside the scope, e.g. `key:` right
    // after `params:` where the parent scan saw nothing deeper.
    for (let index = linesBefore.length - 1; index > scopeLineIndex; index -= 1) {
      const part = parseLine(linesBefore[index])
      if (part.indent <= context.scopeIndent) break
      if (part.key === "type" && part.value) {
        context.componentType = part.value.trim().replace(/^["']|["']$/g, "") || null
        break
      }
    }
  }
  return context
}

function schemaParams(components: Component[], scope: string, type: string | null): ParameterSchema[] {
  if (!type) return []
  const entry = components.find(
    (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
  )
  const params = isRecord(entry?.schema) ? entry.schema.params : null
  if (!Array.isArray(params)) return []
  return params.filter((item): item is ParameterSchema => isRecord(item) && typeof item.name === "string")
}

function parameterOptions(rows: ParameterSchema[]): CompletionOption[] {
  return rows
    .filter((row) => row.configurable !== false)
    .map((row) => ({
      label: String(row.name),
      // The pop-up line itself carries choices/default; a separate info pane
      // would repeat the same sentence.
      detail: parameterCompletionDetail(row),
      kind: "param" as const,
      boost: row.required === true ? 1 : 0,
    }))
}

function componentTypeOptions(components: Component[], scope: string): CompletionOption[] {
  const inScope = components.filter((item) => item.scope === scope && componentState(item) !== "deleted")
  const sorted = [...inScope].sort((left, right) => {
    const enabledDiff =
      Number(componentState(left) !== "enabled") - Number(componentState(right) !== "enabled")
    return enabledDiff || left.type.localeCompare(right.type)
  })
  return sorted.map((item) => {
    const state = componentState(item)
    return {
      label: item.type,
      detail: state === "enabled" ? undefined : state === "disabled" ? "已禁用" : "已删除",
      kind: "type" as const,
      boost: state === "enabled" ? 1 : 0,
    }
  })
}

function documentKeyOptions(): CompletionOption[] {
  return topScopes.map((scope) => ({
    label: scope,
    detail: configTitles[scope] ?? scope,
    kind: "scope" as const,
    boost: scope === "mate" || scope === "task" ? 1 : 0,
  }))
}

function referenceOptions(config: Data): CompletionOption[] {
  const inputs = new Set([
    ...Object.keys(isRecord(config.mate) ? config.mate : {}),
    "task",
    "__experiment_path__",
  ])
  const options: CompletionOption[] = []
  for (const name of inputs) {
    options.push({
      label: `@${name}`,
      detail: name === "task" ? "任务参数" : configTitles.mate,
      kind: "reference",
    })
  }
  for (const scope of scopeNames(config)) {
    for (const entry of listComponentEntries(config, scope)) {
      options.push({ label: `@${entry.name}`, detail: configTitles[scope] ?? scope, kind: "reference" })
    }
  }
  return options
}

function taskTypeOptions(tasks: TrainingTask[]): CompletionOption[] {
  return tasks.map((task) => ({ label: task.type, detail: taskLabel(task.type), kind: "task" as const }))
}

function literalOptions(annotation: unknown): CompletionOption[] {
  return annotationInfo(annotation).literals.map((literal) => ({ label: literal, kind: "value" as const }))
}

function datasetOptions(names: string[]): CompletionOption[] {
  return names.map((name) => ({ label: name, detail: "数据集", kind: "value" as const }))
}

function metadataKeyOptions(parentKey: string | null): CompletionOption[] {
  const keys =
    parentKey === "split"
      ? [
          { key: "id", detail: "已保存数据划分 ID" },
          { key: "version", detail: "数据划分版本" },
        ]
      : parentKey === null
        ? [
            { key: "name", detail: "实验名称" },
            { key: "split", detail: "普通数据划分引用" },
            { key: "federated_split", detail: "联邦划分 ID" },
            { key: "checkpoint", detail: "源模型权重 ID（可选）" },
          ]
        : []
  return keys.map(({ key, detail }) => ({ label: key, detail, kind: "key" }))
}

function splitIdOptions(catalog: CompletionCatalog): CompletionOption[] {
  return (catalog.splits ?? []).map((split) => ({
    label: split.id,
    detail: `${split.name} · v${split.version}`,
    kind: "value",
  }))
}

function federatedSplitIdOptions(catalog: CompletionCatalog): CompletionOption[] {
  return (catalog.federatedSplits ?? []).map((split) => ({
    label: split.id,
    detail: split.name,
    kind: "value",
  }))
}

function safeConfig(text: string): Data {
  // Completion must never throw on half-written YAML; when the last line is
  // still incomplete (e.g. an unterminated quote), parse without it.
  const attempts = [text, text.slice(0, text.lastIndexOf("\n"))]
  for (const attempt of attempts) {
    try {
      const document = parseDocument(attempt, { strict: false })
      if (document.errors.length > 0) continue
      const value = document.toJS({ maxAliasCount: 10 })
      return isRecord(value) ? value : {}
    } catch {
      // Try the next (shorter) attempt.
    }
  }
  return {}
}

/**
 * Decide what the hints should offer at the cursor.  `textBefore` is the whole
 * document up to the cursor position; its last line is the one being typed.
 */
export function matchCompletion(textBefore: string, catalog: CompletionCatalog): CompletionMatch | null {
  const config = safeConfig(textBefore)
  const lines = textBefore.split("\n")
  const current = parseLine(lines[lines.length - 1] ?? "")
  const context = resolveContext(lines.slice(0, -1), current.indent)

  if (current.key !== null) {
    const value = current.value ?? ""
    const rawPrefix = value.trim().length > 0 ? value : ""
    if (context.scope === "batteryland") {
      if (context.parentKey === "split" && current.key === "id") {
        return { options: splitIdOptions(catalog), prefixLength: value.length }
      }
      if (context.parentKey === null && current.key === "federated_split") {
        return { options: federatedSplitIdOptions(catalog), prefixLength: value.length }
      }
      if (context.parentKey === null && current.key === "split") {
        return {
          options: [{ label: "{}", detail: "填写 id 和 version", kind: "value" }],
          prefixLength: value.length,
        }
      }
    }
    if (context.scope === "mate" && context.parentKey === null && current.key === "device") {
      const options = [...new Set(["auto", ...(catalog.devices ?? [])])].map((device) => ({
        label: device,
        detail: device === "auto" ? "自动选择" : "GPU",
        kind: "value" as const,
      }))
      return { options, prefixLength: value.length }
    }
    if (/^["']?\s*@/.test(value)) {
      return { options: referenceOptions(config), prefixLength: value.length }
    }
    if (rawPrefix !== "") {
      // A value is being typed; only known choice sets get candidates.
      if (current.key === "type" && !context.insideParams) {
        if (context.scope === "task")
          return { options: taskTypeOptions(catalog.tasks), prefixLength: value.length }
        if (context.scope && componentScopes.has(context.scope)) {
          return {
            options: componentTypeOptions(catalog.components, context.scope),
            prefixLength: value.length,
          }
        }
      }
      if (context.insideParams && context.parentKey === "params") {
        if (context.scope === "datafactory" && current.key === "dataset") {
          return { options: datasetOptions(catalog.datasetNames), prefixLength: value.length }
        }
        const row = schemaParams(catalog.components, context.scope ?? "", context.componentType).find(
          (item) => item.name === current.key,
        )
        const options = row ? literalOptions(row.annotation) : []
        if (options.length > 0) return { options, prefixLength: value.length }
      }
      return null
    }
    // `key:` with an empty value: the value comes next.
    if (current.key === "type" && !context.insideParams) {
      if (context.scope === "task") return { options: taskTypeOptions(catalog.tasks), prefixLength: 0 }
      if (context.scope && componentScopes.has(context.scope)) {
        return { options: componentTypeOptions(catalog.components, context.scope), prefixLength: 0 }
      }
    }
    if (context.insideParams && context.parentKey === "params") {
      if (context.scope === "datafactory" && current.key === "dataset") {
        return { options: datasetOptions(catalog.datasetNames), prefixLength: 0 }
      }
      const row = schemaParams(catalog.components, context.scope ?? "", context.componentType).find(
        (item) => item.name === current.key,
      )
      const options = row ? literalOptions(row.annotation) : []
      if (options.length > 0) return { options, prefixLength: 0 }
    }
    return null
  }

  // No `key:` on the current line: a key (or partial token) is being typed.
  const typed = current.body.trim()
  if (!/^[A-Za-z_][\w.-]*$/.test(typed)) return null
  if (current.indent === 0) return { options: documentKeyOptions(), prefixLength: typed.length }
  if (context.scope === "batteryland" && context.parentKey !== "split") {
    return {
      options: metadataKeyOptions(context.parentKey),
      prefixLength: typed.length,
    }
  }
  if (context.scope === "batteryland" && context.parentKey === "split") {
    return {
      options: metadataKeyOptions("split"),
      prefixLength: typed.length,
    }
  }
  if (context.insideParams && context.parentKey === "params") {
    return {
      options: parameterOptions(schemaParams(catalog.components, context.scope ?? "", context.componentType)),
      prefixLength: typed.length,
    }
  }
  if (context.scope === "mate" && context.parentKey === null) {
    return {
      options: mateKeys.map((item) => ({ label: item.key, detail: item.detail, kind: "key" as const })),
      prefixLength: typed.length,
    }
  }
  if (context.scope !== null && componentScopes.has(context.scope) && context.parentKey === null) {
    return {
      options: componentEntryKeys.map((item) => ({
        label: item.key,
        detail: item.detail,
        kind: "key" as const,
      })),
      prefixLength: typed.length,
    }
  }
  return null
}

/** Names a parameter can reference in this document; shared with field datalists. */
export function referenceCandidates(config: Data): string[] {
  return referenceOptions(config).map((option) => option.label)
}

/** Hover documentation for the parameter the cursor sits on, if any. */
export function parameterInfoAt(
  text: string,
  pos: number,
  components: Component[],
): { from: number; to: number; label: string; info: string } | null {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1
  const nextBreak = text.indexOf("\n", lineStart)
  const fullLine = text.slice(lineStart, nextBreak < 0 ? text.length : nextBreak)
  const part = parseLine(fullLine)
  if (part.key === null) return null
  const keyStart =
    lineStart +
    (fullLine.length - fullLine.trimStart().length) +
    (fullLine.trimStart().startsWith("- ") ? 2 : 0)
  const keyEnd = keyStart + part.key.length
  if (pos < keyStart || pos > keyEnd) return null
  const context = resolveContext(text.slice(0, lineStart).split("\n"), part.indent)
  if (!context.insideParams || context.parentKey !== "params") return null
  const row = schemaParams(components, context.scope ?? "", context.componentType).find(
    (item) => item.name === part.key,
  )
  if (!row) return null
  const info = annotationInfo(row.annotation)
  const lines = [
    parameterDetail(row),
    info.description,
    row.required === true ? "缺失时校验会失败。" : "",
  ].filter(Boolean)
  return { from: keyStart, to: keyEnd, label: part.key, info: lines.join("\n") }
}
