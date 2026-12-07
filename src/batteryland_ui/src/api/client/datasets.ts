import type { Battery, DataSource, Page, Schema } from "../types"
import { get, qs, request, resource, send } from "./request"

const dataSources = resource("/data-sources")
const datasetRoots = resource("/dataset-roots")
const batteries = resource("/batteries")
const selections = resource("/selections")
const logicalDatasets = resource("/logical-datasets")

export const datasetsApi = {
  sources: (signal?: AbortSignal) =>
    get<Page<DataSource>>(`${dataSources.list}${qs({ page_size: 200 })}`, signal),
  datasetRoots: (signal?: AbortSignal) => get<Schema["DatasetRootInfo"][]>(datasetRoots.list, signal),
  batteries: (
    params: {
      source_ids?: string[]
      q?: string
      availability?: string
      page?: number
      page_size?: number
    } = {},
    signal?: AbortSignal,
  ) => get<Page<Battery>>(`${batteries.list}${qs({ page_size: 120, ...params })}`, signal),
  battery: (id: string, signal?: AbortSignal) => get<Battery>(batteries.one(id), signal),
  batteryClassifications: (
    params: { cursor?: string; limit?: number; source_ids?: string[] } = {},
    signal?: AbortSignal,
  ) =>
    get<Schema["ClassificationPage"]>(
      `${batteries.under("classifications")}${qs({ limit: 200, ...params })}`,
      signal,
    ),
  batteryQuality: (signal?: AbortSignal) => get<Schema["QualityReport"]>(batteries.under("quality"), signal),
  batteryIntegrity: (signal?: AbortSignal) =>
    get<Schema["IntegrityReport"]>(batteries.under("integrity"), signal),
  batteryTrajectories: (ids?: string[], limit = 50, signal?: AbortSignal, maxPoints?: number) =>
    send<Schema["TrajectoryPage"]>(
      `${batteries.under("trajectories")}${qs({ limit, max_points: maxPoints })}`,
      ids?.length ? { ids } : {},
      "POST",
      signal,
    ),
  selectionPreview: (body: Schema["PreviewWrite"], page = 1, signal?: AbortSignal) =>
    request<Page<Battery>>(`${selections.under("preview")}${qs({ page, page_size: 40 })}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
  logicalDatasets: (page = 1, signal?: AbortSignal) =>
    get<Page<Schema["LogicalDataset"]>>(`${logicalDatasets.list}${qs({ page, page_size: 50 })}`, signal),
  logicalDataset: (id: string, signal?: AbortSignal) =>
    get<Schema["LogicalDataset"]>(logicalDatasets.one(id), signal),
  logicalDatasetMembers: (id: string, page = 1, signal?: AbortSignal) =>
    get<Page<Schema["LogicalDatasetMember"]>>(
      `${logicalDatasets.under(id, "members")}${qs({ page, page_size: 50 })}`,
      signal,
    ),
  createLogicalDataset: (body: Schema["LogicalDatasetWrite"]) =>
    send<Schema["LogicalDataset"]>(logicalDatasets.list, body),
  deleteLogicalDataset: (id: string) =>
    request<{ deleted: boolean }>(logicalDatasets.one(id), { method: "DELETE" }),
}
