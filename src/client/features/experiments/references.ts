import { queryOptions } from "@tanstack/react-query"
import { type ResourceReference, translateReferences } from "../../../contracts/compute/references"
import { request } from "../../api/http"

export function referenceIndex(entries: ResourceReference[]) {
  const labels = new Map(entries.map((r) => [r.key, r.label]))
  const keys = new Map(entries.map((r) => [r.label, r.key]))
  return {
    label: (value: string) => labels.get(value) ?? value,
    display: (text: string) => translateReferences(text, labels),
    resolve: (text: string) => translateReferences(text, keys),
    graphs: entries.filter((r) => r.kind === "onnx"),
    weights: entries.filter((r) => r.kind === "checkpoint"),
  }
}
export const emptyReferences = referenceIndex([])
export const referencesQuery = queryOptions({
  queryKey: ["experiments", "references"],
  queryFn: ({ signal }) => request<ResourceReference[]>("experiments/references", { signal }),
  select: referenceIndex,
  staleTime: 3000,
})
