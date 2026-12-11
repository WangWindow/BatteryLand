import { type Document, isMap, isSeq, parseDocument } from "yaml"
import type { Component, TrainingTask } from "../../api/types"
import {
  type ConfigComponent,
  type Data,
  isRecord,
  listComponentEntries,
  scopeNames,
} from "../../lib/config-document"
import { configTitles } from "../../lib/config-metadata"
import { federatedTask, strategyFields } from "../../lib/federated"
import { knownTask, taskRequiresCheckpoint, taskShape } from "../../lib/task-support"

/**
 * Inline lint rules for the YAML editor.  Pure functions over the document
 * text plus the component catalog; positions come from the YAML node ranges so
 * markers land on the offending text.  Server validation stays authoritative —
 * these are the hints shown while typing.
 */

export type ConfigDiagnostic = {
  from: number
  to: number
  severity: "error" | "warning"
  message: string
}

export type LintCatalog = {
  components: Component[]
  tasks?: TrainingTask[]
}

function range(
  node: { range?: [number, number, number] | null },
  length: number,
): { from: number; to: number } {
  const start = node.range?.[0] ?? 0
  return { from: Math.min(start, Math.max(0, length - 1)), to: Math.min(start + 1, Math.max(1, length)) }
}

/** Names a parameter value can reference in this document. */
function definedNames(config: Data): Set<string> {
  const names = new Set<string>()
  for (const scope of scopeNames(config)) {
    for (const entry of listComponentEntries(config, scope)) names.add(entry.name)
  }
  for (const key of Object.keys(isRecord(config.mate) ? config.mate : {})) names.add(key)
  names.add("task")
  names.add("__experiment_path__")
  return names
}

function referenceDiagnostics(
  params: unknown,
  paramsNode: YamlMap | null | undefined,
  names: Set<string>,
  length: number,
  out: ConfigDiagnostic[],
): void {
  if (!isRecord(params)) return
  const found = new Set<string>()
  for (const value of Object.values(params)) {
    if (typeof value !== "string" || !value.startsWith("@") || value.length === 1) continue
    const name = value.slice(1)
    if (!names.has(name) && !found.has(name)) found.add(name)
  }
  if (found.size === 0) return
  // Point at the offending value node when it is a scalar under params.
  const valueNode = paramsNode?.items.find((pair) => {
    const source = (pair.value as { source?: string } | null)?.source ?? ""
    return [...found].some((name) => source === `@${name}` || source.includes(`@${name}`))
  })?.value as YamlNode | null | undefined
  const node: YamlNode = valueNode?.range ? valueNode : (paramsNode ?? { range: null })
  const { from, to } = range(node, length)
  out.push({
    from,
    to,
    severity: "error",
    message: `未定义的 @引用：${[...found].map((name) => `@${name}`).join("、")}`,
  })
}

type YamlNode = { range?: [number, number, number] | null }
type YamlMap = YamlNode & { items: Array<{ key: unknown; value: unknown }> }

function componentDiagnostics(
  scope: string,
  component: ConfigComponent,
  node: YamlMap,
  components: Component[],
  names: Set<string>,
  length: number,
  out: ConfigDiagnostic[],
): void {
  const type = typeof component.type === "string" ? component.type.trim() : ""
  const typeNode = node.items.find((pair) => (pair.key as { source?: string } | null)?.source === "type")
    ?.value as YamlNode | null | undefined
  if (type) {
    const known = components.some(
      (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
    )
    if (!known) {
      const title = configTitles[scope] ?? scope
      const { from, to } = typeNode?.range ? range(typeNode, length) : range(node, length)
      out.push({
        from,
        to,
        severity: "warning",
        message: `组件类型 ${type} 不在组件库的「${title}」中，保存前请确认拼写。`,
      })
    }
  }
  const entry = components.find(
    (item) =>
      item.scope === scope && typeof item.type === "string" && item.type.toLowerCase() === type.toLowerCase(),
  )
  const schema = isRecord(entry?.schema) ? entry.schema : null
  const declared = Array.isArray(schema?.params) ? (schema.params as Array<Record<string, unknown>>) : []
  const params = isRecord(component.params) ? component.params : null
  const paramsNode = node.items.find((pair) => (pair.key as { source?: string } | null)?.source === "params")
    ?.value as YamlMap | null | undefined
  const missing = declared
    .filter((item) => item.required === true && typeof item.name === "string" && item.configurable !== false)
    .map((item) => String(item.name))
    .filter((name) => !params || !Object.hasOwn(params, name))
  const missingNode = (paramsNode ?? node) as YamlNode
  if (missing.length > 0 && missingNode.range) {
    const { from, to } = range(missingNode, length)
    out.push({
      from,
      to,
      severity: "warning",
      message: `缺少必填参数：${missing.join("、")}。`,
    })
  }
  referenceDiagnostics(params, (paramsNode ?? null) as YamlMap | null, names, length, out)
}

function scopeDiagnostics(
  document: Document,
  config: Data,
  components: Component[],
  length: number,
  out: ConfigDiagnostic[],
): void {
  const names = definedNames(config)
  const contents = document.contents
  if (!isMap(contents)) return
  for (const pair of contents.items) {
    const keyNode = pair.key as { source?: string } | null
    const scope = typeof keyNode?.source === "string" ? keyNode.source : null
    if (!scope || scope === "mate" || scope === "task" || scope === "batteryland") continue
    const value = pair.value
    if (isMap(value)) {
      componentDiagnostics(
        scope,
        value.toJSON({ maxAliasCount: 10 }) as ConfigComponent,
        value,
        components,
        names,
        length,
        out,
      )
    } else if (isSeq(value)) {
      value.items.forEach((item) => {
        if (!isMap(item)) return
        componentDiagnostics(
          scope,
          item.toJSON({ maxAliasCount: 10 }) as ConfigComponent,
          item,
          components,
          names,
          length,
          out,
        )
      })
    }
  }
}

function metadataDiagnostics(
  document: Document,
  config: Data,
  tasks: TrainingTask[] | undefined,
  length: number,
  out: ConfigDiagnostic[],
): void {
  const raw = config.batteryland
  const envelopeNode = document.get("batteryland") as YamlNode | null
  if (!isRecord(raw)) {
    const { from, to } = envelopeNode?.range ? range(envelopeNode, length) : { from: 0, to: 1 }
    out.push({
      from,
      to,
      severity: "error",
      message: "缺少 BatteryLand 实验信息；请添加 batteryland.name 和数据划分引用。",
    })
    return
  }

  const unknownKeys = Object.keys(raw).filter(
    (key) => !["name", "split", "federated_split", "checkpoint"].includes(key),
  )
  for (const key of unknownKeys) {
    const node = document.getIn(["batteryland", key], true) as YamlNode | null
    const { from, to } = node?.range ? range(node, length) : range(envelopeNode ?? { range: null }, length)
    out.push({
      from,
      to,
      severity: "error",
      message: `batteryland 不支持字段 ${key}。`,
    })
  }

  const nameNode = document.getIn(["batteryland", "name"], true) as YamlNode | null
  if (typeof raw.name !== "string" || !raw.name.trim()) {
    const { from, to } = nameNode?.range
      ? range(nameNode, length)
      : envelopeNode?.range
        ? range(envelopeNode, length)
        : { from: 0, to: 1 }
    out.push({ from, to, severity: "error", message: "batteryland.name 不能为空。" })
  } else if (Array.from(raw.name).length > 200) {
    const { from, to } = nameNode?.range
      ? range(nameNode, length)
      : range(envelopeNode ?? { range: null }, length)
    out.push({ from, to, severity: "error", message: "batteryland.name 最多 200 个字符。" })
  }

  const taskType = isRecord(config.task) && typeof config.task.type === "string" ? config.task.type : ""
  const taskIsKnown = Boolean(
    taskType && (knownTask(taskType) || tasks?.some((task) => task.type === taskType)),
  )
  const shape = taskIsKnown ? taskShape(taskType, tasks) : null
  const hasSplit = Object.hasOwn(raw, "split")
  const hasFederatedSplit = Object.hasOwn(raw, "federated_split")
  if (hasSplit && hasFederatedSplit) {
    const node = document.getIn(["batteryland", "federated_split"], true) as YamlNode | null
    const { from, to } = node?.range ? range(node, length) : range(envelopeNode ?? { range: null }, length)
    out.push({
      from,
      to,
      severity: "error",
      message: "普通数据划分和联邦划分只能填写一个。",
    })
  } else if (shape === "federated") {
    if (!hasFederatedSplit) {
      const { from, to } = envelopeNode?.range ? range(envelopeNode, length) : { from: 0, to: 1 }
      out.push({
        from,
        to,
        severity: "error",
        message: "联邦任务需要 batteryland.federated_split。",
      })
    }
    if (hasSplit) {
      const node = document.getIn(["batteryland", "split"], true) as YamlNode | null
      const { from, to } = node?.range ? range(node, length) : range(envelopeNode ?? { range: null }, length)
      out.push({ from, to, severity: "error", message: "联邦任务应使用 batteryland.federated_split。" })
    }
  } else if (shape !== null) {
    if (hasFederatedSplit) {
      const node = document.getIn(["batteryland", "federated_split"], true) as YamlNode | null
      const { from, to } = node?.range ? range(node, length) : range(envelopeNode ?? { range: null }, length)
      out.push({ from, to, severity: "error", message: "普通任务应使用 batteryland.split 数据划分引用。" })
    } else if (!hasSplit) {
      const { from, to } = envelopeNode?.range ? range(envelopeNode, length) : { from: 0, to: 1 }
      out.push({ from, to, severity: "error", message: "需要 batteryland.split 数据划分引用。" })
    }
  } else if (!hasSplit && !hasFederatedSplit) {
    const { from, to } = envelopeNode?.range ? range(envelopeNode, length) : { from: 0, to: 1 }
    out.push({
      from,
      to,
      severity: "error",
      message: "需要填写 batteryland.split 或 batteryland.federated_split。",
    })
  }

  if (hasSplit) {
    const splitNode = document.getIn(["batteryland", "split"], true) as YamlNode | null
    const split = isRecord(raw.split) ? raw.split : null
    if (split) {
      for (const key of Object.keys(split).filter((item) => item !== "id" && item !== "version")) {
        const node = document.getIn(["batteryland", "split", key], true) as YamlNode | null
        const { from, to } = node?.range
          ? range(node, length)
          : splitNode?.range
            ? range(splitNode, length)
            : range(envelopeNode ?? { range: null }, length)
        out.push({
          from,
          to,
          severity: "error",
          message: `batteryland.split 不支持字段 ${key}。`,
        })
      }
    }
    const idNode = document.getIn(["batteryland", "split", "id"], true) as YamlNode | null
    const versionNode = document.getIn(["batteryland", "split", "version"], true) as YamlNode | null
    if (!split || typeof split.id !== "string" || !split.id.trim()) {
      const { from, to } = idNode?.range
        ? range(idNode, length)
        : splitNode?.range
          ? range(splitNode, length)
          : range(envelopeNode ?? { range: null }, length)
      out.push({ from, to, severity: "error", message: "batteryland.split.id 需要已保存数据划分的 ID。" })
    }
    if (
      !split ||
      typeof split.version !== "number" ||
      !Number.isInteger(split.version) ||
      split.version < 1
    ) {
      const { from, to } = versionNode?.range
        ? range(versionNode, length)
        : splitNode?.range
          ? range(splitNode, length)
          : range(envelopeNode ?? { range: null }, length)
      out.push({
        from,
        to,
        severity: "error",
        message: "batteryland.split.version 需要正整数版本号。",
      })
    }
  }

  if (hasFederatedSplit && (typeof raw.federated_split !== "string" || !raw.federated_split.trim())) {
    const node = document.getIn(["batteryland", "federated_split"], true) as YamlNode | null
    const { from, to } = node?.range ? range(node, length) : range(envelopeNode ?? { range: null }, length)
    out.push({
      from,
      to,
      severity: "error",
      message: "batteryland.federated_split 需要已保存联邦划分的 ID。",
    })
  }

  const checkpointNode = document.getIn(["batteryland", "checkpoint"], true) as YamlNode | null
  const hasCheckpoint = Object.hasOwn(raw, "checkpoint")
  const checkpointId = typeof raw.checkpoint === "string" ? raw.checkpoint.trim() : ""
  if (hasCheckpoint && !checkpointId) {
    const { from, to } = checkpointNode?.range
      ? range(checkpointNode, length)
      : range(envelopeNode ?? { range: null }, length)
    out.push({ from, to, severity: "error", message: "batteryland.checkpoint 需要源模型权重的 ID。" })
  }
  if (taskType && taskRequiresCheckpoint(taskType, tasks) && !checkpointId) {
    const { from, to } = envelopeNode?.range ? range(envelopeNode, length) : { from: 0, to: 1 }
    out.push({
      from,
      to,
      severity: "error",
      message: `任务 ${taskType} 需要 batteryland.checkpoint 源模型 ID。`,
    })
  }
  if (shape === "train" && checkpointId) {
    const { from, to } = checkpointNode?.range
      ? range(checkpointNode, length)
      : range(envelopeNode ?? { range: null }, length)
    out.push({
      from,
      to,
      severity: "error",
      message: "普通训练任务不能绑定源模型；请移除 batteryland.checkpoint。",
    })
  }
}

function federatedDiagnostics(
  document: Document,
  config: Data,
  tasks: TrainingTask[] | undefined,
  length: number,
  out: ConfigDiagnostic[],
): void {
  const task = isRecord(config.task) ? config.task : null
  const taskType = typeof task?.type === "string" ? task.type : ""
  const federated =
    taskType.toLowerCase() === "batterylifefederated" || taskShape(taskType, tasks) === "federated"
  if (!federated || !task) return

  const params = isRecord(task.params) ? task.params : {}
  const paramsNode = (document.getIn(["task", "params"], true) as YamlNode | null) ?? { range: null }
  const addAtPath = (path: string[], message: string, fallback: YamlNode = paramsNode) => {
    const node = (document.getIn(path, true) as YamlNode | null) ?? fallback
    const { from, to } = node.range ? range(node, length) : range(fallback, length)
    out.push({ from, to, severity: "error", message })
  }

  for (const [key, label] of [
    ["rounds", "轮数"],
    ["local_epochs", "本地轮数"],
  ] as const) {
    if (!Object.hasOwn(params, key)) continue
    const value = params[key]
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      addAtPath(["task", "params", key], `${label}需要是正整数。`)
    }
  }

  const descriptor = federatedTask(tasks)
  const strategies = descriptor?.federated?.strategies ?? []
  if (strategies.length === 0) return

  const strategyValue = params.strategy
  const strategyNode = (document.getIn(["task", "params", "strategy"], true) as YamlNode | null) ?? paramsNode
  if (!isRecord(strategyValue)) {
    addAtPath(
      ["task", "params", "strategy"],
      "task.params.strategy 需要包含一个已知的算法名称和参数对象。",
      strategyNode,
    )
    return
  }

  const strategyName = typeof strategyValue.name === "string" ? strategyValue.name.trim() : ""
  const strategy = strategies.find((item) => item.name.toLowerCase() === strategyName.toLowerCase())
  if (!strategy) {
    addAtPath(
      ["task", "params", "strategy", "name"],
      strategyName ? `未知联邦算法：${strategyName}。` : "请在 task.params.strategy.name 选择已知联邦算法。",
      strategyNode,
    )
    return
  }

  const parameterValue = strategyValue.parameters
  const parameterNode =
    (document.getIn(["task", "params", "strategy", "parameters"], true) as YamlNode | null) ??
    (strategyNode as YamlMap)
  if (parameterValue !== undefined && !isRecord(parameterValue)) {
    addAtPath(
      ["task", "params", "strategy", "parameters"],
      `${strategy.name} 的 parameters 需要是对象。`,
      parameterNode,
    )
    return
  }

  const parameters = isRecord(parameterValue) ? parameterValue : {}
  const fields = strategyFields(strategy)
  const fieldsByName = new Map(fields.map((field) => [field.name, field]))
  for (const key of Object.keys(parameters)) {
    if (!fieldsByName.has(key)) {
      addAtPath(
        ["task", "params", "strategy", "parameters", key],
        `${strategy.name} 不支持参数 ${key}。`,
        parameterNode,
      )
    }
  }
  for (const field of fields) {
    if (!Object.hasOwn(parameters, field.name)) {
      if (field.required) {
        addAtPath(
          ["task", "params", "strategy", "parameters", field.name],
          `${strategy.name} 缺少必填参数 ${field.name}。`,
          parameterNode,
        )
      }
      continue
    }
    const value = parameters[field.name]
    const validType =
      field.kind === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : field.kind === "integer"
          ? typeof value === "number" && Number.isInteger(value)
          : field.kind === "boolean"
            ? typeof value === "boolean"
            : typeof value === "string"
    if (!validType) {
      addAtPath(
        ["task", "params", "strategy", "parameters", field.name],
        `${field.name} 的值类型不符合 ${strategy.name} 参数要求。`,
        parameterNode,
      )
      continue
    }
    if (typeof value === "number" && field.minimum !== null && value < field.minimum) {
      addAtPath(
        ["task", "params", "strategy", "parameters", field.name],
        `${field.name} 不能小于 ${field.minimum}。`,
        parameterNode,
      )
    } else if (typeof value === "number" && field.maximum !== null && value > field.maximum) {
      addAtPath(
        ["task", "params", "strategy", "parameters", field.name],
        `${field.name} 不能大于 ${field.maximum}。`,
        parameterNode,
      )
    }
  }
}

/** Syntax plus catalog diagnostics for the current document text. */
export function configDiagnostics(text: string, catalog: LintCatalog): ConfigDiagnostic[] {
  const out: ConfigDiagnostic[] = []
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
  if (document.errors.length === 0) {
    const value = document.toJS({ maxAliasCount: 100 })
    if (isRecord(value)) {
      metadataDiagnostics(document, value, catalog.tasks, text.length, out)
      federatedDiagnostics(document, value, catalog.tasks, text.length, out)
      scopeDiagnostics(document, value, catalog.components, text.length, out)
    } else if (text.trim()) {
      out.push({ from: 0, to: 1, severity: "error", message: "YAML 根节点需要是配置对象。" })
    }
  }
  return out
}
