import { numberFields } from "../../http/experiments"
import { clientLimit, serverOptimizers, simulationStrategies } from "../../http/federation"
import { strategyDefaults, strategyName, validateParameters } from "../strategies"
import { record, type Source, type Warn } from "./catalog"
import type { ResolveSplit } from "./compile"

/** A Flower round dispatches the same local task to each independently bound partition. */
export function compileFederation(mate: Source, resolve: ResolveSplit | undefined, problem: Warn) {
  if (mate.federation === undefined) return
  const path = "mate.federation"
  const plan = mate.federation
  if (!record(plan)) {
    problem(path, "请填写联邦模拟配置。")
    return
  }
  for (const key of Object.keys(plan))
    if (!["clients", "rounds", "strategy", "params"].includes(key)) problem(`${path}.${key}`, "未知联邦参数。")
  const strategy = strategyName(plan.strategy)
  if (!strategy || !simulationStrategies.some((s) => s === strategy)) {
    problem(`${path}.strategy`, `可选策略为 ${simulationStrategies.join("、")}。`)
    return
  }
  const params = plan.params ?? {}
  if (!record(params)) {
    problem(`${path}.params`, "聚合参数需要键值映射。")
    return
  }
  validateParameters(strategy, params, (key, message) => problem(`${path}.params.${key}`, message))
  const { min, max } = numberFields.epochs
  if (typeof mate.epochs !== "number" || !Number.isInteger(mate.epochs) || mate.epochs < min || mate.epochs > max)
    problem("mate.epochs", `本地轮数应为 ${min} 至 ${max} 的整数。`)
  if (!Array.isArray(plan.clients) || plan.clients.length < 2 || plan.clients.length > clientLimit) {
    problem(`${path}.clients`, `请选择 2 至 ${clientLimit} 个客户端。`)
    return
  }
  const bindings = new Set<string>()
  const clients = plan.clients.map((client, i) => {
    const at = `${path}.clients.${i}`
    if (!record(client) || typeof client.dataset !== "string" || !client.dataset.trim()) {
      problem(at, `请为客户端 ${i + 1} 选择划分。`)
      return { name: "", id: "" }
    }
    for (const key of Object.keys(client))
      if (key !== "name" && key !== "dataset") problem(`${at}.${key}`, "客户端仅接受 name 和 dataset。")
    const binding = client.dataset.trim()
    if (bindings.has(binding)) problem(`${at}.dataset`, "不同客户端不能使用同一划分。")
    bindings.add(binding)
    const split = resolve?.(binding)
    if (resolve && !split) problem(`${at}.dataset`, `划分 ${binding} 不存在或已删除。`)
    if (
      client.name !== undefined &&
      (typeof client.name !== "string" || client.name.length > 64 || /\p{Cc}/u.test(client.name))
    )
      problem(`${at}.name`, "客户端名称最多 64 个字符。")
    return { name: typeof client.name === "string" ? client.name.trim() : "", id: split?.id ?? "", split }
  })
  return {
    primary: clients[0]?.split,
    fields: {
      epochs: plan.rounds,
      local_epochs: mate.epochs,
      additional_splits: clients.slice(1).map((client) => client.id),
      client_names: clients.map((client) => client.name),
      federated_strategy: strategy,
      strategy_parameters: {
        ...strategyDefaults(
          strategy,
          serverOptimizers.find((name) => name === params.server_optimizer),
        ),
        ...params,
      },
    },
  }
}
