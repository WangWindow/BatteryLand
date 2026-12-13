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

/** The server room settings a federated experiment declares under `batteryland.federated`. */
export type RoomSettings = Schema["FederatedRoomSettings"]
/** The server-side room of one federated experiment. */
export type FederatedRoomInfo = Schema["FederatedRoomState"]
export type FederatedRoomStatus = FederatedRoomInfo["status"]
/** One joined client.  Only the client itself knows the dataset it picked. */
export type FederatedClient = Schema["FederatedClient"]
export type FederatedClientStatus = FederatedClient["status"]
/**
 * `GET /validated-experiments/{id}/federated-clients`.  `room` is null until
 * the experiment has been started; `join_allowed` and `join_blocked_reason`
 * drive the join control.
 */
export type FederatedRoom = Schema["FederatedRoom"]
/** The body of a join: the client's own logical dataset choice. */
export type JoinFederatedClient = Schema["FederatedClientJoin"]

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
