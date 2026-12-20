import type { Binding, NetworkConfig } from "./experiments"

export const simulationStrategies = ["FedAvg", "FedProx", "FedOpt"] as const
export const federationStrategies = [...simulationStrategies, "SCAFFOLD"] as const
export const clientLimit = 8
export type FederationStrategy = (typeof federationStrategies)[number]
export const serverOptimizers = ["yogi", "adam", "adagrad", "sgd"] as const
export type ServerOptimizer = (typeof serverOptimizers)[number]
export interface StrategyParameters {
  mu?: number
  server_optimizer?: ServerOptimizer
  server_lr?: number
  server_beta1?: number
  server_beta2?: number
  server_tau?: number
  scaffold_server_lr?: number
}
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
