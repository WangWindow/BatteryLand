import type { OperationLogEntry, OperationLogMeta, Page, Schema } from "../types"
import { get, qs, resource } from "./request"

const catalog = resource("/catalog")
const operationLogs = resource("/operation-logs")

export const systemApi = {
  catalogStatus: (signal?: AbortSignal) => get<Schema["CatalogStatus"]>(catalog.under("status"), signal),
  operationLogs: (
    params: { q?: string; category?: string; page?: number; page_size?: number } = {},
    signal?: AbortSignal,
  ) => get<Page<OperationLogEntry>>(`${operationLogs.list}${qs({ page_size: 50, ...params })}`, signal),
  operationLogMeta: (signal?: AbortSignal) => get<OperationLogMeta>(operationLogs.under("meta"), signal),
}
