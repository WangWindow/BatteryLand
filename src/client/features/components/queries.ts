import { queryOptions, skipToken } from "@tanstack/react-query"
import {
  bindingKey,
  type ComponentDetails,
  type Registration,
  type Registry,
  type SetComponentState,
  type UploadComponent,
} from "../../../contracts/http/components"
import { request } from "../../api/http"

export const componentId = (item: Registration) => bindingKey(item.scope, item.type)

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
          request<ComponentDetails>(`components/${componentId(item)}${version ? `?digest=${version}` : ""}`, { signal })
      : skipToken,
  })

export function changeState(item: Registration, state: SetComponentState["state"]) {
  return request<Registration>(`components/${componentId(item)}`, {
    method: "PUT",
    body: JSON.stringify({ key: item.key, state }),
  })
}
export function upload(input: UploadComponent) {
  return request<Registration>("components", { method: "POST", body: JSON.stringify(input) })
}
