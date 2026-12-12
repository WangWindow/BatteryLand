import type { CheckpointBundle, Component, Page, Schema } from "../types"
import { file, get, qs, request, resource, send } from "./request"

const components = resource("/components")
const checkpoints = resource("/checkpoints")
const training = resource("/training")

export const componentsApi = {
  components: (signal?: AbortSignal) => get<Component[]>(components.list, signal),
  tasks: (signal?: AbortSignal) => get<Schema["TaskDescriptor"][]>(training.under("tasks"), signal),
  configSchema: (signal?: AbortSignal) =>
    get<Record<string, unknown>>(training.under("config-schema"), signal),
  componentSchema: (scope: string, type: string, signal?: AbortSignal) =>
    get<Record<string, unknown>>(components.under(scope, type, "schema"), signal),
  componentSource: (scope: string, type: string, signal?: AbortSignal) =>
    get<Schema["ComponentSource"]>(components.under(scope, type, "source"), signal),
  setComponentState: (scope: string, type: string, state: "enabled" | "disabled") =>
    send<Component>(components.under(scope, type), { state }, "PATCH"),
  deleteComponent: (scope: string, type: string) =>
    request<Component>(components.under(scope, type), { method: "DELETE" }),
  restoreComponent: (scope: string, type: string) =>
    send<Component>(components.under(scope, type, "restore")),
  updateComponent: (scope: string, type: string, data: File) => {
    const form = new FormData()
    form.set("file", data)
    return file<Component>(components.under(scope, type), form, "PUT")
  },
  uploadComponent: (scope: string, data: File) => {
    const form = new FormData()
    form.set("scope", scope)
    form.set("file", data)
    return file<Schema["ComponentUpload"]>(components.under("uploads"), form)
  },
  checkpoints: (
    params: {
      component_id?: string
      source_experiment_id?: string
      q?: string
      page?: number
      page_size?: number
    } = {},
    signal?: AbortSignal,
  ) => get<Page<CheckpointBundle>>(`${checkpoints.list}${qs({ page_size: 50, ...params })}`, signal),
  checkpoint: (id: string, signal?: AbortSignal) => get<CheckpointBundle>(checkpoints.one(id), signal),
  uploadCheckpoint: (input: {
    componentId: string
    file: File
    name?: string
    description?: string
    labelScaler?: File | null
    lifeClassScaler?: File | null
    sourceExperimentId?: string
  }) => {
    const form = new FormData()
    form.set("component_id", input.componentId)
    form.set("file", input.file)
    if (input.name?.trim()) form.set("name", input.name.trim())
    if (input.description?.trim()) form.set("description", input.description.trim())
    if (input.labelScaler) form.set("label_scaler", input.labelScaler)
    if (input.lifeClassScaler) form.set("life_class_scaler", input.lifeClassScaler)
    if (input.sourceExperimentId) form.set("source_experiment_id", input.sourceExperimentId)
    return file<CheckpointBundle>(checkpoints.list, form)
  },
  updateCheckpoint: (id: string, body: Schema["CheckpointUpdate"]) =>
    send<CheckpointBundle>(checkpoints.one(id), body, "PATCH"),
  deleteCheckpoint: (id: string) => request<{ deleted: boolean }>(checkpoints.one(id), { method: "DELETE" }),
}
