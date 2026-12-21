import { componentScopes, definition, onnxOnly, taskSpec } from "../../contracts/compute/components/catalog"
import { strategyDefaults, strategyHints, strategyName } from "../../contracts/compute/strategies"
import { transferFields } from "../../contracts/compute/transfer"
import type { Parameter, Registry } from "../../contracts/http/components"
import { partitionLabel, predictionTarget } from "../../contracts/http/datasets"
import { type Devices, gpuName } from "../../contracts/http/devices"
import type { Partition } from "../../contracts/http/experiments"
import { serverOptimizers, simulationStrategies } from "../../contracts/http/federation"
import type { referenceIndex } from "../features/experiments/references"
import { componentAt, describeField } from "./fields"
import { type Entries, normalizePath, references } from "./yamlFields"

export interface Hints {
  names?: ReturnType<typeof referenceIndex>
  registry?: Registry
  partitions: Partition[]
  devices?: Devices
}

function keysFor(parent: string, entries: Entries, registry?: Registry): readonly string[] {
  const path = normalizePath(parent)
  const task = taskSpec(entries.get("task.type")?.value, registry)
  if (!path) return ["mate", ...componentScopes(registry)]
  if (path === "mate") {
    const keys = ["seed", "device", "experiment", "target_task_type"]
    if (task?.kind !== "evaluate") keys.push("epochs", "lr")
    if (task?.kind === "evaluate") keys.push("pretrain_path", "evaluation_role")
    if (task?.kind === "transfer") keys.push("pretrain_path", "transfer")
    return keys
  }
  if (path === "mate.transfer") return Object.keys(transferFields)
  if (path === "mate.federation") return ["strategy", "rounds", "clients", "params"]
  if (path === "mate.federation.clients") return ["dataset", "name"]
  if (path === "mate.federation.params") {
    const strategy = strategyName(entries.get("mate.federation.strategy")?.value)
    const optimizer = serverOptimizers.find((s) => s === entries.get("mate.federation.params.server_optimizer")?.value)
    return strategy ? Object.keys(strategyDefaults(strategy, optimizer)) : []
  }
  const owner = componentAt(parent, entries, registry)
  if (!owner) return []
  if (owner.scope === path) {
    const keys = owner.scope === "task" ? ["type"] : ["type", "name"]
    if (owner.component?.parameters.length || owner.component?.acceptsExtraParams) keys.push("params")
    return keys
  }
  if (path === `${owner.scope}.params`) return owner.component?.parameters.map((p) => p.name) ?? []
  if (path === "validate.params.used_metric") return [...references(entries, "metric").keys()]
  return []
}

// Uploaded defaults are Python source expressions. Only insert YAML-safe literals.
function literal(parameter: Parameter | undefined) {
  const value = parameter?.default
  if (value === undefined || value === "null" || value === "None") return
  if (value === "True" || value === "False") return value.toLowerCase()
  if (/^(?:true|false|-?\d+(\.\d+)?([eE][+-]?\d+)?|"([^"\\]|\\.)*")$/.test(value)) return value
}

export function properties(parent: string, entries: Entries, registry?: Registry, editing?: string) {
  return keysFor(parent, entries, registry).flatMap((key) => {
    const path = parent ? `${parent}.${key}` : key
    if (entries.has(path) && key !== editing) return []
    const { description, range, context } = describeField(path, entries, registry)
    if (context?.bound && editing !== key) return []
    const metric = normalizePath(parent) === "validate.params.used_metric"
    let value = metric ? JSON.stringify(`@${key}`) : literal(context?.parameter)
    if (!parent && context) value = "\n  type: "
    return [{ key, value, detail: range || description, description, required: context?.parameter?.required }]
  })
}

export function valuesFor(path: string, entries: Entries, hints: Hints) {
  const choices = new Map<string, string>()
  const key = normalizePath(path)
  const owner = componentAt(path, entries, hints.registry)
  if (owner?.bound) return choices
  const task = taskSpec(entries.get("task.type")?.value, hints.registry)
  const graph = onnxOnly(definition("model", entries.get("model.type")?.value, hints.registry))
  const reference = (name: string) => {
    const field = entries.get(`mate.${name}`)
    if (field?.value) choices.set(JSON.stringify(`@${name}`), `${field.path} = ${field.value}`)
  }
  if (owner && key === `${owner.scope}.type`) {
    for (const item of owner.choices) {
      const name =
        owner.scope === "metric" &&
        owner.typePath !== "metric.type" &&
        !entries.has(owner.typePath.replace(/\.type$/, ".name"))
          ? item.type.toLowerCase()
          : item.type
      choices.set(name, item.summary || item.parameters.map((p) => p.name).join(", ") || owner.scope)
    }
  } else if (key === "datafactory.params.dataset" || key === "mate.federation.clients.dataset") {
    const clients = new Set(
      Array.from(entries.values())
        .filter((e) => e.path !== path && normalizePath(e.path) === "mate.federation.clients.dataset")
        .map((e) => e.value),
    )
    for (const p of hints.partitions) {
      const name = hints.names?.label(p.binding) ?? p.binding
      if (key === "mate.federation.clients.dataset" && (!p.counts.train || clients.has(name))) continue
      choices.set(
        JSON.stringify(name),
        `${partitionLabel(p)} · 训练 ${p.counts.train} 验证 ${p.counts.validation} 测试 ${p.counts.test}`,
      )
    }
  } else if (key === "mate.pretrain_path") {
    if (graph) {
      for (const item of hints.names?.graphs ?? []) choices.set(JSON.stringify(item.label), "ONNX 模型")
      return choices
    }
    for (const item of hints.names?.weights ?? []) {
      if (task?.kind === "transfer" && !item.transferSource) continue
      choices.set(JSON.stringify(item.label), "训练权重")
    }
  } else if (key === "mate.federation.strategy") {
    for (const strategy of simulationStrategies) choices.set(strategy, strategyHints[strategy])
  } else if (key === "mate.federation.params.server_optimizer") {
    for (const name of serverOptimizers) choices.set(name, "服务端优化器")
  } else if (key === "mate.device") {
    if (graph) {
      const path = entries.get("mate.pretrain_path")?.value
      const selected = hints.names?.graphs.find((item) => item.label === path || item.key === path)
      if (!selected || selected.targets.includes("cpu")) choices.set("cpu", "CPU 推理")
      if (selected && !selected.targets.includes("cuda")) return choices
    }
    choices.set("auto", "调度器分配空闲 GPU")
    for (const gpu of hints.devices?.gpus ?? []) choices.set(`cuda:${gpu.index}`, gpuName(gpu))
  } else if (key === "mate.evaluation_role") {
    choices.set("validation", "验证组")
    choices.set("test", "测试组")
  } else if (key === "mate.target_task_type") {
    choices.set(predictionTarget.type, `${predictionTarget.type.toUpperCase()} / ${predictionTarget.unit}`)
  } else if (key === "runtime.params.device") reference("device")
  else if (key === "optimizers.params.model") {
    for (const [name, field] of references(entries, "model")) choices.set(JSON.stringify(`@${name}`), field.path)
  } else if (key.startsWith("validate.params.used_metric.")) {
    for (const [name, field] of references(entries, "metric")) choices.set(JSON.stringify(`@${name}`), field.path)
  } else if (owner?.parameter) {
    const { parameter, component } = owner
    const rule = parameter.constraint
    if (rule?.enum) for (const option of rule.enum) choices.set(JSON.stringify(option), "组件允许的取值")
    if (rule && "const" in rule) choices.set(JSON.stringify(rule.const), "组件固定值")
    const value = literal(parameter)
    if (value !== undefined) choices.set(value, "构造参数默认值")
    if (component?.registration?.origin === "uploaded") {
      const expected = ({ int: "number", float: "number", str: "string", bool: "boolean" } as Record<string, string>)[
        parameter.annotation ?? ""
      ]
      for (const field of entries.values()) {
        if (!/^mate\.[^.]+$/.test(field.path) || (expected && field.kind !== expected)) continue
        if (field.kind === "number" || field.kind === "boolean" || field.key === parameter.name || expected)
          reference(field.key)
      }
    } else if (key === "optimizers.params.used_parameters") {
      const lp = task?.staged && entries.get(owner.typePath.replace(/\.type$/, ".name"))?.value === "optimizer_LP"
      if (!lp) choices.set("ALL", "训练全部参数")
      const head = definition("model", entries.get("model.type")?.value, hints.registry)?.headParameters
      if (head && ((task?.kind === "transfer" && !task.staged) || lp)) choices.set(JSON.stringify(head), "只训练预测头")
    } else if (key === "model.params.charge_discharge_length" || key === "model.params.early_cycle_threshold") {
      const mate = key.endsWith(".charge_discharge_length") ? "charge_discharge_len" : "early_cycle_threshold"
      const linked = entries.get(`datafactory.params.${mate}`)
      if (linked?.kind === "number" && (mate !== "early_cycle_threshold" || task?.kind === "train")) {
        choices.set(linked.value, linked.path)
      }
      reference(parameter.name)
    } else if (key === "others.params.monitor") {
      for (const field of entries.values())
        if (normalizePath(field.path).startsWith("validate.params.used_metric.") && field.value.startsWith("@"))
          choices.set(field.key, field.value)
    } else if (rule?.type === "boolean" || value === "true" || value === "false" || parameter.annotation === "bool") {
      choices.set("true", "启用")
      choices.set("false", "关闭")
    } else if (key === "schedulers.params.train_epochs" || key === "task.params.ft_epochs") {
      const lp = entries.get(owner.typePath.replace(/\.type$/, ".name"))?.value === "scheduler_LP"
      reference(lp ? "lp_epochs" : "epochs")
    } else if (key === "optimizers.params.lr" || key === "schedulers.params.max_lr") reference("lr")
    else reference(parameter.name)
  }
  if (
    owner &&
    key.startsWith(`${owner.scope}.params.`) &&
    (owner.component?.acceptsExtraParams || owner.component?.registration?.origin === "uploaded")
  ) {
    for (const [name, token] of references(entries)) {
      if (
        !name ||
        token.path === owner.typePath ||
        token.path === owner.typePath.replace(/\.type$/, ".name") ||
        token.path === "task.type"
      )
        continue
      choices.set(JSON.stringify(`@${name}`), token.path)
    }
  }
  return choices
}
