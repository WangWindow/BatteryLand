import { channelMismatch, federationIssue, onnxOnly, record } from "../../../contracts/compute/components/catalog"
import type { Registration, Registry } from "../../../contracts/http/components"
import { examples } from "../experiments/examples"

type Example = (typeof examples)[number]

export interface SimulationSetup {
  model: Registration
  factory: Registration
  validate: Registration
  task: Registration
  example: Example
}

/** Optional hooks must not make models unavailable. Required dependencies are checked on the actual draft. */
function trainingExamples(registry: Registry) {
  const hooks = new Set(registry.filter((c) => c.scope === "hook").map((c) => c.type.toLowerCase()))
  return examples
    .filter((e) => e.template === "train")
    .map((e) => {
      const doc = { ...e.doc }
      const active = (Array.isArray(doc.hook) ? doc.hook : [doc.hook]).filter(
        (h) => record(h) && typeof h.type === "string" && hooks.has(h.type.toLowerCase()),
      )
      if (!active.length) delete doc.hook
      else if (Array.isArray(doc.hook)) doc.hook = active
      return { ...e, doc }
    })
}

export function matches(example: Example, item: Registration) {
  return example.type(item.scope)?.toLowerCase() === item.type.toLowerCase()
}

function setupFor(model: Registration, active: Registry, templates: Example[]): SimulationSetup | string {
  const issue = federationIssue(model)
  if (issue) return issue
  const tasks = active.filter((c) => c.scope === "task" && !federationIssue(c))
  if (!tasks[0]) return "请在组件库启用训练任务。"
  const factories = active.filter((c) => c.scope === "datafactory" && !federationIssue(c) && !channelMismatch(model, c))
  if (!factories[0])
    return model.channels
      ? `缺少支持 ${model.channels.join("、")} 通道的联邦数据工厂。`
      : "请在组件库启用支持联邦模拟的数据工厂。"
  const validators = active.filter((c) => c.scope === "validate" && !federationIssue(c))
  const preferred = templates.find((e) => matches(e, model))
  const compatible = templates.find((e) => factories.some((c) => matches(e, c)))
  const example = preferred ?? compatible ?? templates[0]
  if (!example) return "DeepPlatform 未提供用于初始化模拟的训练配置。"
  const task = tasks.find((c) => matches(example, c)) ?? tasks[0]
  const factory = factories.find((c) => matches(example, c)) ?? factories[0]
  const data = example.doc.datafactory
  const log = matches(example, factory) && record(data) && record(data.params) && data.params.log_eol === true
  const candidates = validators.filter((c) => !!c.capabilities?.includes("log_eol") === log)
  const validate = candidates.find((c) => matches(example, c)) ?? candidates[0]
  if (!validate) return `缺少支持 ${log ? "log(EOL)" : "EOL"} 的联邦验证组件。`
  return { model, factory, validate, task, example }
}

/** Use the live catalog, including uploads. A model never needs a bundled YAML of its own. */
export function simulationModels(registry: Registry) {
  const active = registry.filter(
    (item) => item.state === "enabled" && !onnxOnly(item) && !item.capabilities?.includes("deployment_only"),
  )
  const templates = trainingExamples(active)
  return active
    .filter((item) => item.scope === "model")
    .sort((a, b) => a.type.localeCompare(b.type))
    .map((model) => {
      const result = setupFor(model, active, templates)
      const issue = typeof result === "string" ? result : undefined
      const setup = typeof result === "string" ? undefined : result
      return { value: model.type, label: model.type, disabled: !setup, issue, setup }
    })
}
