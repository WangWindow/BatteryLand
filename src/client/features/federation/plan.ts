import { parseDocument } from "yaml"
import { record } from "../../../contracts/compute/components/catalog"
import { strategyName } from "../../../contracts/compute/strategies"
import { numberFields, yamlLimit } from "../../../contracts/http/experiments"
import { type StrategyParameters, simulationStrategies } from "../../../contracts/http/federation"
import { experimentYaml } from "../experiments/yaml"

export interface ClientInput {
  name: string
  dataset: string
}

export function newSimulation(model: string) {
  const name = `${model} · 联邦模拟`
  const doc = parseDocument(experimentYaml("train", name, { binding: "" }, model))
  // The local task keeps its own epochs. The server binds a combined dataset at launch.
  doc.setIn(["mate", "epochs"], 1)
  doc.setIn(
    ["mate", "federation"],
    doc.createNode({
      rounds: numberFields.epochs.initial,
      strategy: simulationStrategies[0],
      clients: [{ dataset: "" }, { dataset: "" }],
    }),
  )
  for (const key of ["dataset", "root_path", "num_workers", "eval_cycle_min", "eval_cycle_max"])
    doc.deleteIn(["datafactory", "params", key])
  return { name, yaml: doc.toString({ lineWidth: 0 }) }
}

/** Read partially filled rows too, keeping the YAML as the only editable state. */
export function simulationPlan(text: string) {
  if (!text || text.length > yamlLimit) return
  try {
    const doc = parseDocument(text)
    if (doc.errors.length) return
    const { mate, model, datafactory } = doc.toJS({ maxAliasCount: 0 })
    const plan = mate?.federation
    if (!record(plan) || !Array.isArray(plan.clients)) return
    const clients: ClientInput[] = plan.clients.map((c) => ({
      name: typeof c?.name === "string" ? c.name : "",
      dataset: typeof c?.dataset === "string" ? c.dataset : "",
    }))
    const strategy = strategyName(plan.strategy)
    const params = record(plan.params) ? (plan.params as StrategyParameters) : {}
    return {
      clients,
      strategy,
      params,
      name: typeof mate.experiment === "string" ? mate.experiment : "",
      device: typeof mate.device === "string" ? mate.device : undefined,
      rounds: typeof plan.rounds === "number" ? plan.rounds : undefined,
      epochs: typeof mate.epochs === "number" ? mate.epochs : undefined,
      model: typeof model?.type === "string" ? model.type : "",
      cutoff:
        typeof datafactory?.params?.early_cycle_threshold === "number"
          ? datafactory.params.early_cycle_threshold
          : undefined,
    }
  } catch {
    return
  }
}
export type SimulationPlan = NonNullable<ReturnType<typeof simulationPlan>>
