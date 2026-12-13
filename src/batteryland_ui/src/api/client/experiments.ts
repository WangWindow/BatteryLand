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

export const experimentsApi = {
  experiments: (
    params: { page?: number; page_size?: number; q?: string; state?: string; federated?: boolean } = {},
    signal?: AbortSignal,
  ) => get<Page<ExperimentSummary>>(`${experiments.list}${qs({ page_size: 50, ...params })}`, signal),
  experiment: (id: string, signal?: AbortSignal) => get<Experiment>(experiments.one(id), signal),
  experimentStatus: (id: string, signal?: AbortSignal) =>
    get<Schema["ExperimentStatus"]>(experiments.under(id, "status"), signal),
  validateFederated: (config_text: string, federated_split_id: string, checkpoint_id?: string | null) =>
    send<Validation>(training.under("validation"), {
      config_text,
      federated_split_id,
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
