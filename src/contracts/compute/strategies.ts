import {
  type FederationStrategy,
  federationStrategies,
  type ServerOptimizer,
  type StrategyParameters,
  serverOptimizers,
} from "../http/federation"

export const strategyHints: Record<FederationStrategy, string> = {
  FedAvg: "按训练电芯数加权平均客户端模型。",
  FedProx: "为本地训练添加近端项，限制客户端模型偏离轮初全局模型。",
  FedOpt: "在服务端使用优化器更新全局模型，客户端仍按本地配置训练。",
  SCAFFOLD: "使用每个客户端与全局控制变量的差值校正本地梯度。",
}
export const parameterHints: Record<keyof StrategyParameters, string> = {
  mu: "FedProx 近端项强度，非负，0 表示不加约束。",
  server_optimizer: "服务端优化器，可选 yogi、adam、adagrad 或 sgd。",
  server_lr: "服务端学习率，正数，默认 0.01。",
  server_beta1: "一阶矩衰减系数，SGD 下表示动量。范围 [0, 1)，默认 0.9。",
  server_beta2: "二阶矩衰减系数，范围 [0, 1)，默认 0.99。",
  server_tau: "自适应更新分母的稳定参数，正数，默认 0.01。",
  scaffold_server_lr: "全局模型向客户端加权均值移动的步长，正数，默认 1。",
}

export function strategyName(value: unknown) {
  if (typeof value === "string") return federationStrategies.find((name) => name.toLowerCase() === value.toLowerCase())
}

export function strategyDefaults(
  strategy: FederationStrategy,
  optimizer: ServerOptimizer = "yogi",
): StrategyParameters {
  switch (strategy) {
    case "FedAvg":
      return {}
    case "FedProx":
      return { mu: 0.01 }
    case "SCAFFOLD":
      return { scaffold_server_lr: 1 }
    case "FedOpt":
      return {
        server_optimizer: optimizer,
        server_lr: 0.01,
        ...(optimizer !== "adagrad" && { server_beta1: 0.9 }),
        ...((optimizer === "yogi" || optimizer === "adam") && { server_beta2: 0.99 }),
        ...(optimizer !== "sgd" && { server_tau: 0.01 }),
      }
  }
}

export function validateParameters(
  strategy: FederationStrategy,
  parameters: StrategyParameters,
  issue: (key: string, message: string) => void,
) {
  const defaults = strategyDefaults(strategy, parameters.server_optimizer)
  if (strategy === "FedProx" && parameters.mu === undefined) issue("mu", "请填写 FedProx 的近端项强度 mu，例如 0.01。")
  for (const [key, value] of Object.entries(parameters)) {
    if (!Object.hasOwn(defaults, key)) {
      issue(key, `${strategy} 当前不使用参数 ${key.slice(0, 60)}。`)
    } else if (key === "server_optimizer") {
      if (!serverOptimizers.some((x) => x === value)) issue(key, parameterHints.server_optimizer)
    } else if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (key === "mu" ? value < 0 : key.startsWith("server_beta") ? value < 0 || value >= 1 : value <= 0)
    ) {
      issue(key, parameterHints[key as keyof StrategyParameters])
    }
  }
}
