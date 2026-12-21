import rules from "../compute/flower.schema.json" with { type: "json" }
import type { Binding, NetworkConfig } from "./experiments"

export type SimulationStrategy = keyof typeof rules.definitions
export const simulationStrategies = Object.keys(rules.definitions) as SimulationStrategy[]
// SCAFFOLD is readable on earlier runs, but it isn't a strategy of this Flower adapter.
export const federationStrategies = [...simulationStrategies, "SCAFFOLD"] as const
export const clientLimit = 8
export type FederationStrategy = (typeof federationStrategies)[number]
export const serverOptimizers = rules.definitions.FedOpt.properties.server_optimizer.enum
type ParameterKeys = {
  [Name in SimulationStrategy]: keyof (typeof rules.definitions)[Name]["properties"]
}[SimulationStrategy]
export type NumericParameter = Exclude<ParameterKeys, "server_optimizer">
export type StrategyParameters = Partial<Record<NumericParameter, number>> & { server_optimizer?: string }

export interface FederationOptions {
  federated_strategy: FederationStrategy
  strategy_parameters?: StrategyParameters
  additional_splits: string[]
  client_names?: string[]
  local_epochs: number
}
export type FederatedConfig = NetworkConfig & FederationOptions
export interface Participant extends Binding {
  client: number
  splitId: string
  versionId: string
  sourceId: string
  datasetSignature: string
  splitSignature: string
}
