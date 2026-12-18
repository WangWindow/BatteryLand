import type { Registration, Registry } from "../../http/components"
import { models } from "../../http/experiments"

export const taskTypes = {
  BatteryLifeRun: "模型训练",
  BatteryLifeEvaluate: "模型评估或推理",
  BatteryLifeFinetune: "迁移学习对照",
  BatteryLifeFederated: "Flower 单机联邦模拟",
}

export const scopeLabels = {
  batteryland: "工作台绑定",
  mate: "运行参数",
  task: "实验任务",
  hook: "批次日志",
  runtime: "运行环境",
  datafactory: "数据工厂",
  model: "模型",
  optimizers: "优化器",
  schedulers: "学习率调度器",
  loss: "损失函数",
  metric: "评估指标",
  validate: "验证",
  others: "其他组件",
}

const network = [
  "d_ff",
  "d_model",
  "charge_discharge_length",
  "early_cycle_threshold",
  "dropout",
  "e_layers",
  "d_layers",
]
const optim = ["model", "lr", "weight_decay", "used_parameters"]
export const components = {
  task: Object.keys(taskTypes).map((type) => ({ type, params: [] as string[] })),
  runtime: [{ type: "accelerator", params: ["device"] }],
  datafactory: [
    {
      type: "BatteryLifeDatasetFactory",
      params: [
        "dataset",
        "batch_size",
        "early_cycle_threshold",
        "charge_discharge_len",
        "root_path",
        "num_workers",
        "seq_len",
        "eval_cycle_min",
        "eval_cycle_max",
        "weighted_loss",
      ],
    },
  ],
  model: [
    ...models.map((type) => ({
      type,
      params: type === "CPTransformer" ? [...network, "n_heads", "activation", "output_num", "factor"] : network,
    })),
    { type: "ONNX", params: [] as string[] },
  ],
  optimizers: [
    { type: "adamBuilder", params: optim },
    { type: "adamWBuilder", params: optim },
  ],
  schedulers: [{ type: "oneCycleLRBuilder", params: ["train_epochs", "max_lr", "pct_start"] }],
  loss: [
    { type: "mse", params: [] },
    { type: "mae", params: [] },
  ],
  metric: ["mae", "mape", "rmse", "mse", "accuracy"].map((type) => ({
    type,
    params: type === "accuracy" ? ["k"] : [],
  })),
  validate: [{ type: "batteryLifeValidate", params: ["used_metric"] }],
  hook: [{ type: "print_batch_log", params: ["interval"] }],
  others: [
    {
      type: "earlystop",
      params: ["enable", "patience", "least_epoch", "monitor", "which_is_better", "delta", "verbose"],
    },
  ],
}
export type Scope = keyof typeof components
export const scopes = Object.keys(components) as Scope[]
export type Source = Record<string, unknown>
export const record = (value: unknown): value is Source => !!value && typeof value === "object" && !Array.isArray(value)
export type Warn = (path: string, message: string) => void

type Definition = { type: string; params: string[]; registration?: Registration }
export function definitions(scope: Scope, registry?: Registry, includeInactive = false): Definition[] {
  const original = components[scope] as readonly { type: string; params: readonly string[] }[]
  if (!registry) return original.map((c) => ({ type: c.type, params: [...c.params] }))
  return registry
    .filter((item) => item.scope === scope && (includeInactive || item.state === "enabled"))
    .map((item) => ({ type: item.type, params: item.parameters.map((p) => p.name), registration: item }))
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
    if (root === "mate" || root === "batteryland") continue
    const scope = root.toLowerCase() as Scope
    if (!Object.hasOwn(components, scope)) {
      problem(root, `未登记的组件域 ${root}。请选择 ${scopes.join("、")}。`)
      continue
    }
    if (entries.has(scope)) problem(root, "组件域重复，名称不区分大小写。")
    const multiple = Array.isArray(items)
    const group = multiple ? items : [items]
    if ((scope === "task" && multiple) || (scope !== "metric" && group.length > 1))
      problem(root, `当前${scopeLabels[scope]}只支持一个组件。`)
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
    first: (scope: Scope, required = false) => {
      const item = entries.get(scope)?.[0]
      if (required && !item) problem(scope, `缺少${scopeLabels[scope]} ${scope}。`)
      return item
    },
    metrics: entries.get("metric") ?? [],
  }
}
