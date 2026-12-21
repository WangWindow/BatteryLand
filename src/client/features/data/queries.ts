import { type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query"
import { App } from "antd"
import type { Catalog, InspectionJob, SelectionInfo } from "../../../contracts/http/catalog"
import type {
  BulkSelection,
  FilePage,
  FileQuery,
  Library,
  Registration,
  Selection,
  Source,
} from "../../../contracts/http/data"
import type { CellPreview } from "../../../contracts/http/signals"
import { request } from "../../api/http"
import { compareNames } from "../../ui/format"

export type SelectionChange = Selection | BulkSelection | null

export const libraryQuery = queryOptions({
  queryKey: ["library"],
  queryFn: ({ signal }) => request<Library>("library", { signal }),
  select: (library) => ({
    ...library,
    sources: library.sources.map((source) => ({
      ...source,
      groups: source.groups.toSorted((a, b) => compareNames(a.name, b.name)),
    })),
  }),
  refetchInterval: (query) => (query.state.status === "error" ? 4000 : 30_000),
})

export function filesQuery(id: string, options: FileQuery) {
  const search = new URLSearchParams({ ...options, page: String(options.page) })
  return queryOptions({
    queryKey: ["files", id, options],
    queryFn: ({ signal }) => request<FilePage>(`sources/${id}/files?${search}`, { signal }),
  })
}

export const inspectionQuery = queryOptions({
  queryKey: ["inspections"],
  queryFn: ({ signal }) => request<InspectionJob | null>("inspections", { signal }),
  staleTime: 0,
})

export function inspectionPlan(id: string, query: FileQuery) {
  const search = new URLSearchParams({ ...query, page: "1" })
  return queryOptions({
    queryKey: ["inspection-plan", id, query],
    queryFn: ({ signal }) => request<SelectionInfo>(`sources/${id}/inspection-plan?${search}`, { signal }),
    staleTime: 0,
  })
}

export function selectionQuery(id: string) {
  return queryOptions({
    queryKey: ["selection", id],
    queryFn: ({ signal }) => request<SelectionInfo>(`sources/${id}/selection`, { signal }),
    staleTime: 0,
  })
}

export function catalogQuery(id: string) {
  const url = id ? `sources/${id}/catalog` : "library/catalog"
  return queryOptions({
    queryKey: ["catalog", id],
    queryFn: ({ signal }) => request<Catalog>(url, { signal }),
    gcTime: 60000,
  })
}

export function refreshSelection(cache: QueryClient, id: string) {
  return Promise.all([
    cache.invalidateQueries({ queryKey: ["library"] }),
    cache.invalidateQueries({ queryKey: ["files", id] }),
    cache.invalidateQueries({ queryKey: ["inspection-plan", id] }),
    cache.invalidateQueries({ queryKey: ["selection", id] }),
  ])
}

export function refreshProfiles(cache: QueryClient, id: string) {
  return Promise.all([
    cache.invalidateQueries({ queryKey: ["files", id] }),
    cache.invalidateQueries({ queryKey: ["selection", id] }),
    cache.invalidateQueries({ queryKey: ["catalog", id] }),
    cache.invalidateQueries({ queryKey: ["cells"] }),
    cache.invalidateQueries({ queryKey: ["inspection-plan", id] }),
    cache.invalidateQueries({ queryKey: ["catalog", ""] }),
    cache.invalidateQueries({ queryKey: ["source-matches"] }),
    cache.invalidateQueries({ queryKey: ["dataset"] }),
    cache.invalidateQueries({ queryKey: ["partitions"] }),
    cache.invalidateQueries({ queryKey: ["logs"] }),
    cache.invalidateQueries({ queryKey: ["reader"], refetchType: "none" }),
  ])
}

/** Display each curve as it arrives. Refresh shared catalog queries once even if the tab closes. */
export function previewReader(cache: QueryClient) {
  let queue = Promise.resolve()
  const updated = new Set<string>()
  return ({ id, sourceId, expected }: { id: string; sourceId: string; expected?: string }, signal: AbortSignal) => {
    // The server reads one cell at a time. Leave the rest cancellable and let other tabs make progress.
    const job = queue.then(async () => {
      signal.throwIfAborted()
      const result = await request<CellPreview>(`sources/${sourceId}/files/${id}/preview`, {
        method: "POST",
        body: JSON.stringify({ expected }),
      })
      updated.add(sourceId)
      return result
    })
    const tail = job.then(
      () => undefined,
      () => undefined,
    )
    queue = tail
    return job.finally(() => {
      if (queue === tail) {
        for (const origin of updated) void refreshProfiles(cache, origin)
        updated.clear()
      }
    })
  }
}

export function useSourceActions() {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const reload = async (id?: string) => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["library"] }),
      cache.invalidateQueries({ queryKey: ["logs"] }),
      ...(id
        ? [refreshProfiles(cache, id)]
        : [
            cache.invalidateQueries({ queryKey: ["catalog"] }),
            cache.invalidateQueries({ queryKey: ["source-matches"] }),
            cache.invalidateQueries({ queryKey: ["cells"] }),
          ]),
    ])
  }
  const onError = (error: Error) => {
    message.error(error.message)
  }
  const register = useMutation({
    mutationFn: (body: Registration) =>
      request<{ id: string }>("sources", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => reload(),
    onError: () => cache.invalidateQueries({ queryKey: ["logs"] }),
  })
  const refresh = useMutation({
    mutationFn: (id: string) => request<{ dropped: number }>(`sources/${id}/refresh`, { method: "POST" }),
    onSuccess: ({ dropped }) => {
      if (dropped) message.warning(`${dropped} 个已选文件有变化或缺失，已移出选择。`)
      else message.success("目录索引已更新")
    },
    onError,
    onSettled: (_, __, id) => reload(id),
  })
  const remove = useMutation({
    mutationFn: ({ id, origin }: Source) =>
      request<void>(`sources/${id}${origin === "upload" ? "?deleteCopies=1" : ""}`, { method: "DELETE" }),
    onSuccess: async (_, { id, origin }) => {
      await reload()
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["dataset"] }),
        cache.invalidateQueries({ queryKey: ["partitions"] }),
      ])
      for (const key of ["files", "selection", "catalog"]) cache.removeQueries({ queryKey: [key, id] })
      message.success(origin === "upload" ? "已移除上传数据源" : "已移除索引，原目录保持不变")
    },
    onError,
  })
  const select = useMutation({
    mutationFn: ({ id, change }: { id: string; change: SelectionChange }) => {
      if (change && "query" in change) {
        return request<void>(`sources/${id}/selection/query`, { method: "POST", body: JSON.stringify(change) })
      }
      return request<void>(
        `sources/${id}/selection`,
        change ? { method: "PATCH", body: JSON.stringify(change) } : { method: "DELETE" },
      )
    },
    onError,
    onSettled: (_, __, { id }) => refreshSelection(cache, id),
  })
  return { register, refresh, remove, select }
}
