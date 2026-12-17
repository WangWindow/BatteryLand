import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query"
import { App } from "antd"
import type { FilePage, FileQuery, Library, Registration, Selection } from "../../../contracts/http/data"
import { request } from "../../api/http"

export const libraryQuery = queryOptions({
  queryKey: ["library"],
  queryFn: ({ signal }) => request<Library>("library", { signal }),
  refetchInterval: (query) => (query.state.status === "error" ? 4000 : 30_000),
})

export function filesQuery(id: string, options: FileQuery) {
  const search = new URLSearchParams({ ...options, page: String(options.page) })
  return queryOptions({
    queryKey: ["files", id, options],
    queryFn: ({ signal }) => request<FilePage>(`sources/${id}/files?${search}`, { signal }),
  })
}

export function useSourceActions() {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const reload = async (id?: string) => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["library"] }),
      cache.invalidateQueries({ queryKey: ["logs"] }),
      ...(id ? [cache.invalidateQueries({ queryKey: ["files", id] })] : []),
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
    mutationFn: (id: string) => request<void>(`sources/${id}`, { method: "DELETE" }),
    onSuccess: async (_, id) => {
      await reload()
      cache.removeQueries({ queryKey: ["files", id] })
      message.success("已移除索引，原目录保持不变")
    },
    onError,
  })
  const select = useMutation({
    mutationFn: ({ id, change }: { id: string; change: Selection | null }) =>
      request<void>(
        `sources/${id}/selection`,
        change ? { method: "PATCH", body: JSON.stringify(change) } : { method: "DELETE" },
      ),
    onError,
    onSettled: (_, __, { id }) => reload(id),
  })
  return { register, refresh, remove, select }
}
