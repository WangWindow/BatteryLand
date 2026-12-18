import { baseline, componentYaml } from "../../../contracts/compute/components/templates"
import type { ModelName, Partition } from "../../../contracts/http/experiments"
import type { FederatedConfig, FederationStrategy, StrategyParameters } from "../../../contracts/http/federation"
import { windowLimit } from "../experiments/eligibility"

export interface Room {
  name: string
  model: ModelName
  strategy: FederationStrategy
  parameters: StrategyParameters
  rounds: number
  local: number
}
export interface ClientSet {
  primary: Partition
  additional: string[]
  names: string[]
  parts: Partition[]
}

export function roomExperiment({ primary, additional, names, parts }: ClientSet, room: Room) {
  const defaults = baseline(primary, room.model)
  const config: FederatedConfig = {
    ...defaults,
    federated_strategy: room.strategy,
    strategy_parameters: room.parameters,
    client_names: names,
    local_epochs: room.local,
    epochs: room.rounds,
    additional_splits: additional,
    early_cycles: Math.min(defaults.early_cycles, ...parts.map(windowLimit)),
  }
  const name = room.name.trim() || `${primary.dataset.slice(0, 58)} · Flower ${room.strategy}`
  return { name, version: primary.versionId, split: primary.id, yaml: componentYaml(config, name, primary, parts) }
}
