import { stringify } from "yaml"
import { record } from "../../../contracts/compute/components/catalog"
import { bindingKey, type Registration } from "../../../contracts/http/components"

import { examples as providerExamples } from "../experiments/examples"

interface Example {
  name?: string
  params: Record<string, unknown>
  multiple: boolean
}

/** Use a matching example from the provider, never another component's parameters. */
const examples = new Map<string, Example>()
for (const { doc } of providerExamples) {
  for (const [scope, group] of Object.entries(doc)) {
    if (scope === "mate") continue
    for (const entry of Array.isArray(group) ? group : [group]) {
      if (!record(entry) || typeof entry.type !== "string") continue
      const key = bindingKey(scope, entry.type)
      if (!examples.has(key))
        examples.set(key, {
          name: typeof entry.name === "string" ? entry.name : undefined,
          params: record(entry.params) ? entry.params : {},
          multiple: Array.isArray(group),
        })
    }
  }
}

/** Only materialize parameters declared by this component. Missing required keys remain visible to schema validation. */
export function initialParameters(item: Registration, values: Record<string, unknown>, includeDefaults: boolean) {
  const params: Record<string, unknown> = Object.create(null)
  for (const p of item.parameters) {
    if (Object.hasOwn(values, p.name) && values[p.name] !== undefined) params[p.name] = values[p.name]
    else if (!p.required && includeDefaults && p.default !== undefined) {
      try {
        params[p.name] = JSON.parse(p.default)
      } catch {
        // Non-literal Python expressions are evaluated by the constructor.
      }
    }
  }
  return params
}

export function example(item: Registration, includeDefaults: boolean) {
  const { scope, type } = item
  const entry = examples.get(bindingKey(scope, type))
  const params = initialParameters(item, entry?.params ?? {}, includeDefaults)
  for (const p of item.parameters) if (p.required && !Object.hasOwn(params, p.name)) params[p.name] = null
  const name = entry?.name
  const component = { type, ...(name && { name }), ...(Object.keys(params).length && { params }) }
  return stringify({ [scope]: entry?.multiple ? [component] : component }, { lineWidth: 0 })
}
