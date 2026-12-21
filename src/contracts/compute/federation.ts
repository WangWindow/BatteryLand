import type { Binding, ExperimentConfig } from "../http/experiments"
import { type FederatedConfig, federationStrategies } from "../http/federation"

import { strategyDefaults, strategyName } from "./strategies"

export function isFederated(config?: ExperimentConfig): config is FederatedConfig {
  return (
    !!config &&
    "federated_strategy" in config &&
    federationStrategies.some((strategy) => config.federated_strategy === strategy)
  )
}
export function aggregation(config: ExperimentConfig) {
  if (!isFederated(config)) return ""
  const strategy = strategyName(config.federated_strategy)
  const optimizer =
    config.strategy_parameters?.server_optimizer ?? (strategy && strategyDefaults(strategy).server_optimizer)
  return optimizer ? `${config.federated_strategy} · ${optimizer}` : config.federated_strategy
}

export function clientLabel(config: FederatedConfig, index: number, dataset?: string) {
  const name = config.client_names?.[index] || dataset
  const label = `客户端 ${index + 1}`
  return name && name !== label ? `${name} · ${label}` : label
}

export function clientSplits(config: FederatedConfig) {
  return [config.split_id, ...config.additional_splits]
}

/** Excluded members are counted per partition, never as participating cells. */
export function clientCounts(clients: Binding[]) {
  return clients.reduce(
    (sum, { counts }) => ({
      train: sum.train + counts.train,
      validation: sum.validation + counts.validation,
      test: sum.test + counts.test,
      excluded: sum.excluded + counts.excluded,
    }),
    { train: 0, validation: 0, test: 0, excluded: 0 },
  )
}
