import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import {
  type AssignEnvironment,
  changingEnvironment as active,
  type ChangePackages,
  type EnvironmentCatalog,
  type EnvironmentOperation,
  type PythonEntry,
  type PythonPackage,
  purposes,
} from "../../../contracts/http/environments"
import { request } from "../../api/http"

export const kindNames = { managed: "工作台创建", venv: "venv", conda: "Conda", system: "系统 Python" }
export { active }

export function roles(catalog: EnvironmentCatalog, id: string) {
  return purposes.filter((purpose) => catalog.selected[purpose] === id)
}

export function post<T>(path: string, data: unknown, method = "POST") {
  return request<T>(`environments${path}`, { method, body: JSON.stringify(data) })
}

function refreshChecks(client: QueryClient) {
  for (const purpose of purposes) void client.invalidateQueries({ queryKey: [purpose] })
}

export function refreshCatalog(client: QueryClient) {
  refreshChecks(client)
  void client.invalidateQueries({ queryKey: ["runs", "status"] })
  return client.invalidateQueries({ queryKey: ["python", "catalog"] })
}

export function useCatalog(enabled = true) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["python", "catalog"],
    enabled,
    queryFn: ({ signal }) => request<EnvironmentCatalog>("environments", { signal }),
    refetchInterval: (q) => (active(q.state.data?.operation) ? 1200 : 12000),
    staleTime: 0,
  })
  const completed = query.data?.operation?.finishedAt
  useEffect(() => {
    if (completed) refreshChecks(client)
  }, [client, completed])
  return query
}

export function packagesQuery(entry: PythonEntry, catalog: EnvironmentCatalog) {
  const op = catalog.operation
  const applies = op?.environment === entry.id
  return queryOptions({
    queryKey: ["python", "packages", entry.id, applies ? op?.finishedAt : null],
    queryFn: ({ signal }) => request<PythonPackage[]>(`environments/${entry.id}/packages`, { signal }),
    enabled: entry.available && !(applies && active(op)),
    staleTime: 20000,
    retry: false,
  })
}

export function useSelection() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: AssignEnvironment) => post<void>("/selection", request, "PUT"),
    onSuccess: () => refreshCatalog(client),
  })
}

export function useChangePackages(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ChangePackages) => post<EnvironmentOperation>(`/${id}/packages`, input),
    onSuccess: () => refreshCatalog(client),
  })
}
