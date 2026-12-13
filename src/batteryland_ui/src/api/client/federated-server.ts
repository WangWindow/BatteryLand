import { get, resource, send } from "./request"

/**
 * The federated server now runs inside this repository and the platform starts
 * and stops it as a local process.  The backend contract is documented in
 * docs/architecture/federated-learning.md; these local types stand in until the
 * generated schema carries them.
 */

export type FederatedServerState = "stopped" | "starting" | "running" | "failed"

export type FederatedServerRoomStatus = "waiting" | "training" | "completed" | "failed"

export type FederatedServerFailureReason = "join_timeout" | "too_few_updates" | "aborted" | "error"

export type FederatedServerRoom = {
  room_id: string
  name: string
  status: FederatedServerRoomStatus
  /** Current round number; 0 before training starts. */
  round: number
  rounds: number
  expected_clients: number
  joined: number
  best_round: number | null
  failure: { reason: FederatedServerFailureReason; detail: string } | null
}

export type FederatedServerStrategy = { name: string; description: string }

export type FederatedServerStatus = {
  status: FederatedServerState
  /** e.g. http://127.0.0.1:8317; null unless running. */
  url: string | null
  /** Why the server failed or could not start. */
  error: string | null
  rooms: FederatedServerRoom[]
  /** The strategies the server can run. */
  strategies: FederatedServerStrategy[]
}

const federated = resource("/federated")
const server = federated.under("server")

export const federatedServerApi = {
  federatedServerStatus: (signal?: AbortSignal) => get<FederatedServerStatus>(server, signal),
  startFederatedServer: () => send<FederatedServerStatus>(federated.under("server", "start")),
  stopFederatedServer: () => send<FederatedServerStatus>(federated.under("server", "stop")),
}
