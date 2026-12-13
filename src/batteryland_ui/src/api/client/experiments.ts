import type {
  Artifact,
  Experiment,
  ExperimentSummary,
  Metric,
  Page,
  Result,
  Schema,
  Validation,
} from "../types"
import { get, getText, qs, request, resource, send } from "./request"

const experiments = resource("/validated-experiments")
const training = resource("/training")
const experimentArtifacts = resource("/experiments")
const artifacts = resource("/artifacts")

/**
 * The server room settings a federated experiment stores under
 * `batteryland.federated`.  The strategy is configured for the server and
 * executed by the server; a client is told it when it joins.
 *
 * The backend contract is documented in docs/architecture/federated-learning.md.
 * These local types stand in until the generated schema carries them.
 */
export type RoomSettings = {
  expected_clients: number
  rounds: number
  local_epochs: number
  strategy: { name: string; parameters: Record<string, unknown> }
}

export type FederatedRoomStatus = "creating" | "waiting" | "training" | "completed" | "failed" | "interrupted"

/** The server-side room of one federated experiment. */
export type FederatedRoomInfo = {
  id: string | null
  status: FederatedRoomStatus
  joined: number
  expected_clients: number
  rounds: number
  completed_rounds: number
  error: string | null
}

export type FederatedClientStatus =
  | "preparing"
  | "joining"
  | "training"
  | "completed"
  | "failed"
  | "interrupted"

/**
 * One joined client.  Only the client knows the dataset it picked; the server
 * stores just the reference so it can say which logical dataset it is.
 */
export type FederatedClient = {
  name: string
  dataset: { id: string; version: number; name: string }
  status: FederatedClientStatus
  detail: string | null
}

/**
 * `GET /validated-experiments/{id}/federated-clients`.  `room` is null until
 * the experiment has been started; `join_allowed` and `join_blocked_reason`
 * drive the join control.
 */
export type FederatedRoom = {
  room: FederatedRoomInfo | null
  join_allowed: boolean
  join_blocked_reason: string | null
  clients: FederatedClient[]
}

/** The body of a join: the client's own logical dataset choice. */
export type JoinFederatedClient = {
  name: string
  split_id: string
  split_version: number
}

export const experimentsApi = {
  experiments: (
    params: { page?: number; page_size?: number; q?: string; state?: string; federated?: boolean } = {},
    signal?: AbortSignal,
  ) => get<Page<ExperimentSummary>>(`${experiments.list}${qs({ page_size: 50, ...params })}`, signal),
  experiment: (id: string, signal?: AbortSignal) => get<Experiment>(experiments.one(id), signal),
  experimentStatus: (id: string, signal?: AbortSignal) =>
    get<Schema["ExperimentStatus"]>(experiments.under(id, "status"), signal),
  /** A federated experiment names no dataset, so validation sends no split fields. */
  validateFederated: (config_text: string, checkpoint_id?: string | null) =>
    send<Validation>(training.under("validation"), {
      config_text,
      checkpoint_id: checkpoint_id || null,
    }),
  validate: (config_text: string, split_id: string, split_version: number, checkpoint_id?: string | null) =>
    send<Validation>(training.under("validation"), {
      config_text,
      split_id,
      split_version,
      checkpoint_id: checkpoint_id || null,
    }),
  saveExperiment: (body: Schema["ValidatedExperimentWrite"]) => send<Experiment>(experiments.list, body),
  updateExperiment: (id: string, body: Schema["ValidatedExperimentUpdate"]) =>
    send<Experiment>(experiments.one(id), body, "PUT"),
  deleteExperiment: (id: string) => request<{ deleted: boolean }>(experiments.one(id), { method: "DELETE" }),
  submit: (id: string) => send<Experiment>(experiments.under(id, "submit")),
  stop: (id: string) => send<Experiment>(experiments.under(id, "stop")),
  federatedRoom: (id: string, signal?: AbortSignal) =>
    get<FederatedRoom>(experiments.under(id, "federated-clients"), signal),
  joinFederatedClient: (id: string, body: JoinFederatedClient) =>
    send<FederatedClient>(experiments.under(id, "federated-clients"), body),
  results: (id: string, signal?: AbortSignal) =>
    get<Result>(experimentArtifacts.under(id, "results"), signal),
  metrics: (
    id: string,
    params: { stage?: string; name?: string; after_epoch?: number; page?: number; page_size?: number } = {},
    signal?: AbortSignal,
  ) => get<Page<Metric>>(`${experimentArtifacts.under(id, "metrics")}${qs(params)}`, signal),
  artifacts: (id: string, signal?: AbortSignal) =>
    get<Artifact[]>(experimentArtifacts.under(id, "artifacts"), signal),
  artifactText: (id: string, signal?: AbortSignal) => getText(artifacts.under(id, "preview", "text"), signal),
  logs: (id: string, stream = "console", cursor?: string, signal?: AbortSignal) =>
    get<Schema["LogChunk"]>(
      `${experimentArtifacts.under(id, "logs")}${qs({ stream, cursor, limit_bytes: 65536 })}`,
      signal,
    ),
}
