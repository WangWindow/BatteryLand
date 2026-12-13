import type {
  Battery,
  FederatedSplit,
  FederatedSplitGenerate,
  FederatedSplitPreview,
  Page,
  Schema,
  Split,
  SplitWrite,
} from "../types"
import { file, get, qs, request, resource, send } from "./request"

const splits = resource("/splits")
const federatedSplits = resource("/federated-splits")

export const splitsApi = {
  splits: (
    params: {
      page?: number
      page_size?: number
      q?: string
      source_ids?: string[]
      logical_dataset_id?: string
    } = {},
    signal?: AbortSignal,
  ) => get<Page<Split>>(`${splits.list}${qs({ page_size: 50, ...params })}`, signal),
  split: (id: string, signal?: AbortSignal) => get<Split>(splits.one(id), signal),
  previewSplit: (body: SplitWrite) => send<Schema["SplitPreviewResponse"]>(splits.under("preview"), body),
  createSplit: (body: SplitWrite) => send<Split>(splits.list, body),
  updateSplit: (id: string, body: Schema["SplitUpdate"]) => send<Split>(splits.one(id), body, "PUT"),
  deleteSplit: (id: string) => request<{ deleted: boolean }>(splits.one(id), { method: "DELETE" }),
  previewSplitMerge: (body: Schema["MergePreviewWrite"], signal?: AbortSignal) =>
    send<Schema["MergePreview"]>(splits.under("merge", "preview"), body, "POST", signal),
  mergeSplits: (body: Schema["SplitMergeWrite"]) => send<Split>(splits.under("merge"), body),
  splitMembers: (id: string, partition?: string, page = 1, q?: string, signal?: AbortSignal) =>
    get<Page<Battery>>(`${splits.under(id, "members")}${qs({ partition, q, page, page_size: 100 })}`, signal),
  previewSplitImport: (data: File, bindings: Record<string, string> = {}) => {
    const form = new FormData()
    form.set("file", data)
    form.set("member_bindings", JSON.stringify(bindings))
    return file<Schema["SplitImportPreview"]>(splits.under("import", "preview"), form)
  },
  importSplit: (data: File, bindings: Record<string, string> = {}) => {
    const form = new FormData()
    form.set("file", data)
    form.set("member_bindings", JSON.stringify(bindings))
    return file<Split>(splits.under("import"), form)
  },
  federatedSplit: (id: string, signal?: AbortSignal) => get<FederatedSplit>(federatedSplits.one(id), signal),
  previewFederatedSplit: (body: FederatedSplitGenerate, signal?: AbortSignal) =>
    send<FederatedSplitPreview>(federatedSplits.under("preview"), body, "POST", signal),
  federatedSplitMembers: (id: string, client: string, page = 1, q?: string, signal?: AbortSignal) =>
    get<Page<Battery>>(
      `${federatedSplits.under(id, "members")}${qs({ client, q, page, page_size: 100 })}`,
      signal,
    ),
}
