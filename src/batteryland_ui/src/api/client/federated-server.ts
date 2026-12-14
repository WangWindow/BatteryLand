import type { Schema } from "../types"
import { get, resource, send } from "./request"

/**
 * The federated server runs inside this repository and the platform starts and
 * stops it as a local process.  The shapes come from the generated schema; the
 * design is documented in docs/architecture/federated-learning.md.
 */

export type FederatedServerStatus = Schema["FederatedServerStatus"]
export type FederatedServerState = FederatedServerStatus["status"]
export type FederatedServerRoom = Schema["FederatedServerRoomSummary"]
/** Current round number is 0 before a room starts training. */
export type FederatedServerRoomStatus = FederatedServerRoom["status"]
export type FederatedServerFailureReason = NonNullable<FederatedServerRoom["failure"]>["reason"]
export type FederatedServerStrategy = Schema["FederatedServerStrategy"]

const federated = resource("/federated")
const server = federated.under("server")

export const federatedServerApi = {
  createFederatedRoom: (body: Schema["ValidatedExperimentWrite"]) =>
    send<Schema["FederatedRoomSummary"]>(federated.under("rooms"), body),
  federatedServerStatus: (signal?: AbortSignal) => get<FederatedServerStatus>(server, signal),
  startFederatedServer: () => send<FederatedServerStatus>(federated.under("server", "start")),
  stopFederatedServer: () => send<FederatedServerStatus>(federated.under("server", "stop")),
}
