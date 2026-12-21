import { queryOptions, skipToken } from "@tanstack/react-query"
import {
  bindingKey,
  type ComponentDetails,
  type Declaration,
  type Registration,
  type Registry,
  type SetComponentState,
  type UploadComponent,
} from "../../../contracts/http/components"
import { request } from "../../api/http"

export const componentId = (item: Pick<Declaration, "scope" | "type">) => bindingKey(item.scope, item.type)

const componentPath = ({ scope, type }: Declaration) =>
  `components/${encodeURIComponent(scope)}/${encodeURIComponent(type)}`

export const registryQuery = queryOptions({
  queryKey: ["components", "list"],
  queryFn: ({ signal }) => request<Registry>("components", { signal }),
  staleTime: 5000,
})

export const entryQuery = (item?: Registration, version?: string) =>
  queryOptions({
    queryKey: ["components", item?.key, version],
    queryFn: item
      ? ({ signal }) =>
          request<ComponentDetails>(`${componentPath(item)}${version ? `?digest=${version}` : ""}`, { signal })
      : skipToken,
  })

export function changeState(item: Registration, state: SetComponentState["state"]) {
  return request<Registration>(componentPath(item), {
    method: "PUT",
    body: JSON.stringify({ key: item.key, state }),
  })
}
export function inspectSource(input: UploadComponent, signal: AbortSignal) {
  return request<Declaration[]>("components/inspect", { method: "POST", body: JSON.stringify(input), signal })
}

export function syncPlatform() {
  return request<{ count: number; missing: string[] }>("components/sync", { method: "POST" })
}

export function upload(input: UploadComponent) {
  return request<Registration>("components", { method: "POST", body: JSON.stringify(input) })
}
