import { parse } from "yaml"
import { definition, record, taskSpec } from "../../../contracts/compute/components/catalog"
import type { Registry } from "../../../contracts/http/components"

export type Template = "train" | "evaluate" | "finetune" | "staged"

const sources = import.meta.glob<string>("../../../deeplatform/configs/*.yaml", {
  query: "?raw",
  import: "default",
  eager: true,
})

export const examples = Object.values(sources).flatMap((text) => {
  let doc: unknown
  try {
    doc = parse(text, { maxAliasCount: 0 })
  } catch {
    return []
  }
  if (!record(doc)) return []
  const fields = doc
  const type = (scope: string) => {
    const entry = fields[scope]
    return record(entry) && typeof entry.type === "string" ? entry.type : undefined
  }
  const task = taskSpec(type("task"))
  if (!task || !type("model") || !type("datafactory")) return []
  const template = task.kind === "transfer" ? (task.staged ? "staged" : "finetune") : task.kind
  return [{ doc, text, template, type }]
})

/** Only offer templates that can run with the active local training components. */
export function simulationModels(registry?: Registry) {
  const models = new Set<string>()
  for (const { template, type } of examples) {
    if (template !== "train" || !taskSpec(type("task"), registry)) continue
    const model = definition("model", type("model"), registry)
    if (
      model &&
      ["datafactory", "validate"].every((scope) =>
        definition(scope, type(scope), registry)?.capabilities?.includes("federated"),
      )
    )
      models.add(model.type)
  }
  return [...models].sort()
}

function example(template: Template, model?: string) {
  const matches = examples.filter((example) => example.template === template)
  const best = matches.find((item) => item.type("model") === model) ?? matches[0]
  if (!best) throw new Error(`DeepPlatform 没有提供 ${template} 示例配置。`)
  return best
}

export function exampleText(template: Template, model?: string) {
  return example(template, model).text
}

export function initialHeadEpochs(model: string) {
  const { doc } = example("staged", model)
  const params = record(doc.task) ? doc.task.params : undefined
  const value = record(params) ? params.lp_epochs : undefined
  const epochs =
    typeof value === "string" && value.startsWith("@") && record(doc.mate) ? doc.mate[value.slice(1)] : value
  return typeof epochs === "number" && epochs > 0 ? epochs : 1
}
