import { parseDocument } from "yaml"
import type { TrainingTask, Validation } from "../../api/types"
import { federatedStrategies, strategyDescription } from "../../lib/federated"
import { limitationLines, limitationTargets, type ValidationTarget } from "../../lib/validation"
import { parameterHover, undeclaredRequiredHint } from "./annotations"
import {
  federatedSettingsSchema,
  schemaAtPath,
  schemaDescription,
  schemaEnum,
  schemaTypeSummary,
  taskEnvelope,
} from "./envelope"
import {
  type ComponentDescriptor,
  componentDefinition,
  componentKey,
  envelopeKeyDescription,
  type JsonSchema,
  mateKeys,
  parameterDescription,
  parameterRows,
  scopeOptions,
  taskDescriptorSchema,
  taskTypeDetail,
  taskTypeOptions,
} from "./schema-model"
import { cursorContext, keyRangeAt, scalarRangeAt } from "./yaml-context"

export type HoverInfo = {
  from: number
  to: number
  title: string
  body: string
}

export type HoverCatalog = {
  schema: JsonSchema
  tasks: TrainingTask[]
  componentSchemas: Record<string, ComponentDescriptor>
  validation?: Validation | null
}

function targetPath(target: ValidationTarget): Array<string | number> {
  switch (target) {
    case "split":
      return ["batteryland", "split"]
    case "federated":
      return ["batteryland", "federated"]
    case "checkpoint":
      return ["batteryland", "checkpoint"]
    case "strategy":
      return ["batteryland", "federated", "strategy"]
    case "strategyParams":
      return ["batteryland", "federated", "strategy", "parameters"]
    case "rounds":
      return ["batteryland", "federated", "rounds"]
    case "localEpochs":
      return ["batteryland", "federated", "local_epochs"]
    case "expectedClients":
      return ["batteryland", "federated", "expected_clients"]
    case "dataset":
      return ["datafactory"]
  }
}

function startsWithPath(path: Array<string | number>, prefix: Array<string | number>): boolean {
  if (path.length < prefix.length) return false
  return prefix.every((part, index) => path[index] === part)
}

function serverLines(path: Array<string | number>, validation: Validation | null | undefined): string[] {
  if (!validation) return []
  const details = limitationLines(validation)
  const byTarget = new Map<ValidationTarget, string[]>()
  for (const line of details) {
    const targets = limitationTargets([line.code])
    for (const target of targets) {
      const current = byTarget.get(target) ?? []
      current.push(line.text)
      byTarget.set(target, current)
    }
  }
  const lines: string[] = []
  for (const line of details) {
    if (line.scope && path[0] === line.scope) lines.push(line.text)
  }
  for (const [target, messages] of byTarget) {
    if (!startsWithPath(path, targetPath(target))) continue
    lines.push(...messages)
  }
  return [...new Set(lines)]
}

function schemaAtScope(schema: JsonSchema, scope: string): JsonSchema | undefined {
  return schema.properties?.[scope]
}

function typeDescription(schema: JsonSchema, scope: string, type: string): string {
  return componentDefinition(schema, scope, type)?.description ?? ""
}

/**
 * Documentation at the cursor: declaration text first, then any server
 * limitation that targets the same binding.
 */
export function hoverAt(text: string, position: number, catalog: HoverCatalog): HoverInfo | null {
  const context = cursorContext(text, position)
  const path = context.path
  const token = context.token
  if (path.length === 0) return null
  const keyRange = keyRangeAt(text, position)
  const valueRange = scalarRangeAt(text, position)
  const range = valueRange ?? keyRange
  if (!range) return null
  const first = path[0]
  let title = ""
  let body = ""

  if (typeof first !== "string") return null
  const taskEntry = entryAtPath(text, ["task"])
  const selectedTaskType = taskEntry && typeof taskEntry.type === "string" ? taskEntry.type.trim() : ""
  if (first === "batteryland") {
    const envelope = taskEnvelope(catalog.tasks, selectedTaskType)
    if (path.length === 1) {
      title = "BatteryLand"
      body = schemaDescription(envelope) || "平台实验绑定：实验名称、数据划分与可选的源模型。"
    } else if (path[1] === "split" && path.length === 3) {
      title = `batteryland.split.${String(path[2])}`
      body =
        path[2] === "id"
          ? "已保存数据划分的 ID；从候选选择会同时写入 id 与 version。"
          : "数据划分的固定版本；与 id 一起写入。"
    } else if (path[1] === "federated") {
      const settingsSchema = federatedSettingsSchema(catalog.tasks, selectedTaskType)
      const node = schemaAtPath(settingsSchema, path.slice(2).map(String))
      const facts = [
        schemaDescription(node),
        node ? `类型：${schemaTypeSummary(node)}` : "",
        schemaEnum(node).length > 0 ? `可选值：${schemaEnum(node).join("、")}` : "",
      ].filter(Boolean)
      if (path.length === 2) {
        title = "batteryland.federated"
        facts.unshift(
          "服务端房间设置：聚合策略、轮数和需要加入的客户端数量；数据集由每个客户端加入时自己选择。",
        )
      } else if (path[2] === "strategy" && path[3] === "name") {
        title = "batteryland.federated.strategy.name"
        const task = catalog.tasks.find(
          (item) => item.type.trim().toLowerCase() === selectedTaskType.toLowerCase(),
        )
        const strategies = federatedStrategies(task)
          .map((strategy) => `${strategy.name}：${strategyDescription(strategy.name, strategy) ?? ""}`)
          .filter(Boolean)
        if (strategies.length > 0) facts.push(`可选策略：${strategies.join("；")}`)
      } else {
        title = `batteryland.federated.${path.slice(2).map(String).join(".")}`
      }
      body = facts.join("\n")
    } else {
      const key = String(path[1])
      const node = schemaAtPath(envelope, [key])
      title = `batteryland.${key}`
      body = [schemaDescription(node) || envelopeKeyDescription(key), schemaTypeSummary(node)]
        .filter(Boolean)
        .join("\n")
    }
  } else if (first === "mate") {
    if (path.length === 1) {
      title = "mate"
      body = `实验元数据。必填项：${mateKeys(catalog.schema).join("、") || "无"}；device 可填 auto 或资源列表中的 cuda:N。`
    } else if (path[1] === "device") {
      title = "mate.device"
      body = "计算设备。可选 auto，或资源接口返回的 cuda:N；训练需要 GPU。"
    } else {
      const property = catalog.schema.properties?.mate?.properties?.[String(path[1])]
      title = `mate.${String(path[1])}`
      body = [
        property?.description,
        property?.type ? `类型：${property.type}` : "",
        property?.default !== undefined ? `默认：${String(property.default)}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    }
  } else if (first === "task") {
    const taskEntry = entryAtPath(text, ["task"])
    const taskType =
      taskEntry && typeof taskEntry.type === "string" ? taskEntry.type.trim().toLowerCase() : ""
    const task = catalog.tasks.find((item) => item.type.trim().toLowerCase() === taskType)
    const schemaDescriptor = task ? taskDescriptorSchema(task) : undefined
    if (path[1] === "type") {
      title = "task.type"
      const types = taskTypeOptions(catalog.schema, catalog.tasks)
      const selected = types.find(
        (item) =>
          item.type.toLowerCase() ===
          String(token.value)
            .trim()
            .replace(/^["']|["']$/g, "")
            .toLowerCase(),
      )
      body = selected
        ? `${taskTypeDetail(selected)}${selected.parameters.length ? `\n任务参数：${selected.parameters.map((row) => row.name).join(" · ")}` : ""}`
        : "任务类型来自 /training/tasks，并与组件声明中的 task 类型匹配。"
    } else if (path[1] === "params" && path.length >= 3) {
      const row = parameterRows(schemaDescriptor).find((item) => item.name === String(path[2]))
      title = `task.params.${String(path[2])}`
      body = row ? parameterHover(row) : "任务参数由该任务声明；未声明的键仍可编辑，最终由服务端校验。"
    } else {
      title = `task.${String(path[1] ?? "")}`
      body = "任务由 provider 声明；选中类型后，它的必填参数会出现在诊断中。"
    }
  } else if (typeof first === "string" && scopeOptions(catalog.schema).some((item) => item.name === first)) {
    const scope = first
    const entryPath = path.at(-1) === "type" ? path.slice(0, -1) : path.slice(0, -2)
    const entry = entryAtPath(text, entryPath)
    const type = entry && typeof entry.type === "string" ? entry.type.trim() : ""
    if (path.at(-1) === "type") {
      title = `${scope}.type`
      body = type
        ? typeDescription(catalog.schema, scope, type)
        : (schemaAtScope(catalog.schema, scope)?.description ?? "")
    } else if (path.at(-2) === "params" && path.length >= 3) {
      const name = String(path.at(-1))
      const descriptor = type ? catalog.componentSchemas[componentKey(scope, type)] : undefined
      const row = parameterRows(descriptor).find((item) => item.name === name)
      title = `${scope}.params.${name}`
      if (row) {
        body = parameterHover(row, parameterDescription(catalog.schema, scope, type, name))
      } else {
        const required = descriptor?.required?.includes(name)
        body = required ? undeclaredRequiredHint : "该参数未在组件声明中；仍可编辑，由服务端做最终校验。"
      }
    } else if (path.length === 1) {
      title = scope
      const description = schemaAtScope(catalog.schema, scope)?.description ?? ""
      const types = catalog.schema.definitions?.[`component:${scope}`]?.oneOf?.length ?? 0
      body = [description, types ? `已声明 ${types} 种组件类型` : ""].filter(Boolean).join("\n")
    } else {
      return null
    }
  } else {
    return null
  }

  const server = serverLines(path, catalog.validation)
  if (server.length > 0) body = [body, ...server].filter(Boolean).join("\n")
  if (!title && !body) return null
  return { from: range.from, to: range.to, title, body }
}

function entryAtPath(text: string, path: Array<string | number>): Record<string, unknown> | null {
  // The simple map/list resolver is enough for hover; unknown documents return null.
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return null
    const value = document.toJS({ maxAliasCount: 20 }) as unknown
    let current: unknown = value
    for (const part of path) {
      if (Array.isArray(current) && typeof part === "number") current = current[part]
      else if (current && typeof current === "object")
        current = (current as Record<string, unknown>)[String(part)]
      else return null
    }
    return current && typeof current === "object" && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
