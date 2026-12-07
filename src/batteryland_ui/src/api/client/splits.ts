import type {
  Battery,
  FederatedSplit,
  FederatedSplitGenerate,
  FederatedSplitPreview,
  FederatedSplitWrite,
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
  federatedSplits: (params: { page?: number; page_size?: number; q?: string } = {}, signal?: AbortSignal) =>
    get<Page<FederatedSplit>>(`${federatedSplits.list}${qs({ page_size: 30, ...params })}`, signal),
  federatedSplit: (id: string, signal?: AbortSignal) => get<FederatedSplit>(federatedSplits.one(id), signal),
  previewFederatedSplit: (body: FederatedSplitGenerate) =>
    send<FederatedSplitPreview>(federatedSplits.under("preview"), body),
  createFederatedSplit: (body: FederatedSplitWrite) => send<FederatedSplit>(federatedSplits.list, body),
  deleteFederatedSplit: (id: string) =>
    request<{ deleted: boolean }>(federatedSplits.one(id), { method: "DELETE" }),
  federatedSplitMembers: (id: string, client: string, page = 1, q?: string, signal?: AbortSignal) =>
    get<Page<Battery>>(
      `${federatedSplits.under(id, "members")}${qs({ client, q, page, page_size: 100 })}`,
      signal,
    ),
}
