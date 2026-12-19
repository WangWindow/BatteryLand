import platform from "../../../deeplatform/schemas/deeplatform.catalog.json" with { type: "json" }
import type { Registration, Registry } from "../../http/components"

export const scopeLabels = {
  mate: "运行参数",
  task: "实验任务",
  hook: "钩子",
  runtime: "运行环境",
  datafactory: "数据工厂",
  model: "模型",
  optimizers: "优化器",
  schedulers: "学习率调度器",
  loss: "损失函数",
  metric: "评估指标",
  validate: "验证",
  others: "其他组件",
} as const

export type Scope = Exclude<keyof typeof scopeLabels, "mate">

/** 实验可以选择的任务。检查和导出 ONNX 是工作台调用的工具任务，示例任务不进入实验。 */
const experimentTasks = new Set(["BatteryLifeRun", "BatteryLifeEvaluate", "BatteryLifeFinetune", "LPFT"])
export const taskTypes: Record<string, string> = {
  BatteryLifeRun: "模型训练",
  BatteryLifeEvaluate: "模型评估或推理",
  BatteryLifeFinetune: "迁移学习：只训练预测头或全量微调",
  LPFT: "迁移学习：先训练预测头再全量微调",
}

/** deeplatform 注册的一个组件类型。 */
export interface Definition {
  type: string
  /** 注册时的原始写法。 */
  registered: string
  /** 实现所在的模块，例如 components.models.CPMLP。 */
  module: string
  /** 构造参数的名称，按构造函数的顺序排列。 */
  params: string[]
  required: string[]
  defaults: Record<string, unknown>
}

function platformTypes(scope: Scope): Definition[] {
  const group = platform.scopes.find((item) => item.scope === scope)
  if (!group) return []
  return group.types
    .filter((item) => scope !== "task" || experimentTasks.has(item.registered))
    .map((item) => ({
      type: item.registered,
      registered: item.registered,
      module: item.module,
      params: item.params.map((field) => field.name),
      required: item.required,
      defaults: item.defaults,
    }))
}

/** 内置组件就是 deeplatform 目录快照里的注册类型，实验在平台上运行。 */
export const components: Record<Scope, Definition[]> = {
  task: platformTypes("task"),
  runtime: platformTypes("runtime"),
  datafactory: platformTypes("datafactory"),
  model: platformTypes("model"),
  optimizers: platformTypes("optimizers"),
  schedulers: platformTypes("schedulers"),
  loss: platformTypes("loss"),
  metric: platformTypes("metric"),
  validate: platformTypes("validate"),
  hook: platformTypes("hook"),
  others: platformTypes("others"),
}
export const scopes = Object.keys(components) as Scope[]
type Choice = Definition & { registration?: Registration }
export type Source = Record<string, unknown>
export const record = (value: unknown): value is Source => !!value && typeof value === "object" && !Array.isArray(value)
export type Warn = (path: string, message: string) => void

export function definitions(scope: Scope, registry?: Registry, includeInactive = false): Choice[] {
  const original: Choice[] = components[scope]
  if (!registry) return original
  return [
    ...original,
    ...registry
      .filter((item) => item.scope === scope && (includeInactive || item.state === "enabled"))
      .map(
        (item): Choice => ({
          type: item.type,
          registered: item.type,
          module: "",
          params: item.parameters.map((p) => p.name),
          required: item.parameters.filter((p) => p.required).map((p) => p.name),
          defaults: {},
          registration: item,
        }),
      ),
  ]
}

interface Spec {
  registration?: Registration
  type: string
  name: string
  path: string
  params: Source
}

/** Keep the component naming and reference rules used by DeepPlatform. No Python imports during editing. */
export function readComponents(raw: Source, mate: Source, problem: Warn, registry?: Registry) {
  const byName = new Map<string, Spec>()
  const entries = new Map<Scope, Spec[]>()
  const reserved = new Set(["task", "__experiment_path__", "_memory", "_scope"])
  for (const key of Object.keys(mate)) {
    if (reserved.has(key.toLowerCase()) || scopes.includes(key.toLowerCase() as Scope))
      problem(`mate.${key}`, "名称与组件域或框架保留名称冲突。")
  }
  for (const [root, items] of Object.entries(raw)) {
    if (root === "mate") continue
    const scope = root.toLowerCase() as Scope
    if (!Object.hasOwn(components, scope)) {
      problem(root, `未登记的组件域 ${root}。请选择 ${scopes.join("、")}。`)
      continue
    }
    if (entries.has(scope)) problem(root, "组件域重复，名称不区分大小写。")
    const multiple = Array.isArray(items)
    const group = multiple ? items : [items]
    if (scope === "task" && multiple) problem(root, "实验任务只能有一个组件。")
    const list: Spec[] = []
    entries.set(scope, list)
    for (const [i, item] of group.entries()) {
      const path = multiple ? `${root}.${i}` : root
      if (!record(item) || typeof item.type !== "string") {
        problem(path, `${scopeLabels[scope]}需要 type 和可选的 params。`)
        continue
      }
      const type = item.type
      const choices = definitions(scope, registry, true)
      const spec = choices.find((c) => c.type.toLowerCase() === type.toLowerCase())
      if (!spec)
        problem(
          `${path}.type`,
          `未支持的${scopeLabels[scope]} ${type}。可用类型为 ${choices
            .filter((c) => c.registration?.state === "enabled" || !c.registration)
            .map((c) => c.type)
            .join("、")}。`,
        )
      const registration = spec?.registration
      if (registration && registration.state !== "enabled")
        problem(
          `${path}.type`,
          `${type} 已${registration.state === "deleted" ? "删除" : "禁用"}，请到组件库恢复或选择其他组件。`,
        )
      for (const key of Object.keys(item)) {
        if (key !== "type" && key !== "params" && (scope === "task" || key !== "name"))
          problem(`${path}.${key}`, "组件只接受 type、params 和可选的 name。task 不设置 name。")
      }
      const name = item.name ?? (multiple ? type : root)
      if (typeof name !== "string" || !name.trim()) {
        problem(`${path}.name`, "组件名称不能为空。")
        continue
      }
      if (scope !== "task" && (byName.has(name) || Object.hasOwn(mate, name) || reserved.has(name)))
        problem(`${path}.name`, `组件名 ${name} 与已有组件、mate 变量或保留名称重复。`)
      const params = record(item.params) ? item.params : {}
      if (item.params !== undefined && !record(item.params)) problem(`${path}.params`, "params 需要键值映射。")
      if (spec)
        for (const key of Object.keys(params)) {
          if (!(spec.params as string[]).includes(key)) problem(`${path}.params.${key}`, `${type} 未支持参数 ${key}。`)
        }
      if (
        registration?.origin === "uploaded" &&
        !(scope === "model" && record(raw.task) && raw.task.type === "BatteryLifeEvaluate")
      ) {
        for (const p of registration.parameters) {
          if (p.required && !Object.hasOwn(params, p.name))
            problem(`${path}.params`, `${type} 缺少必填参数 ${p.name}。`)
        }
      }
      const value = { type: spec?.type ?? type, name, params, path, registration }
      list.push(value)
      byName.set(name, value)
    }
  }

  const resolving = new Set<string>()
  const ordered = new Set<string>()
  function check(spec: Spec) {
    if (ordered.has(spec.name)) return
    resolving.add(spec.name)
    function visit(value: unknown, path: string) {
      if (typeof value === "string" && value.startsWith("@")) {
        const name = value.slice(1)
        if (Object.hasOwn(mate, name)) return
        const next = byName.get(name)
        if (!next) problem(path, `引用 ${value} 未定义，请检查 mate 或组件 name。`)
        else if (resolving.has(name)) problem(path, `组件引用成环，无法使用 ${value}。`)
        else check(next)
      } else if (Array.isArray(value) || record(value)) {
        for (const [k, v] of Object.entries(value)) visit(v, `${path}.${k}`)
      }
    }
    visit(spec.params, `${spec.path}.params`)
    resolving.delete(spec.name)
    ordered.add(spec.name)
  }
  for (const spec of byName.values()) check(spec)
  return {
    entries,
    first: (scope: Scope, required = false) => {
      const item = entries.get(scope)?.[0]
      if (required && !item) problem(scope, `缺少${scopeLabels[scope]} ${scope}。`)
      return item
    },
    /** 列表形式的组件域按 name 查找，例如 LPFT 的 optimizer_FT。 */
    named: (scope: Scope, name: string) => entries.get(scope)?.find((item) => item.name === name),
    metrics: entries.get("metric") ?? [],
  }
}
