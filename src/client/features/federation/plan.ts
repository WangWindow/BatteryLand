import { parseDocument, stringify } from "yaml"
import { record } from "../../../contracts/compute/components/catalog"
import { factoryBindings, federatedBindings } from "../../../contracts/compute/components/schema"
import { strategyName } from "../../../contracts/compute/strategies"
import type { Registration } from "../../../contracts/http/components"
import { numberFields, yamlLimit } from "../../../contracts/http/experiments"
import { type StrategyParameters, simulationStrategies } from "../../../contracts/http/federation"
import { initialParameters } from "../components/samples"
import { matches, type SimulationSetup } from "./models"

export interface ClientInput {
  name: string
  dataset: string
}

export function newSimulation({ model, factory, validate, task, example }: SimulationSetup) {
  const name = `${model.type} · 联邦模拟`
  const preset = (item: Registration) => {
    const entry = example.doc[item.scope]
    return matches(example, item) && record(entry) && record(entry.params) ? entry.params : {}
  }
  const data = initialParameters(factory, preset(factory), !matches(example, factory))
  for (const key of [...factoryBindings, ...federatedBindings]) delete data[key]
  const params = initialParameters(
    model,
    {
      early_cycle_threshold: data.early_cycle_threshold,
      charge_discharge_length: data.charge_discharge_len ?? factory.pointsPerCycle,
      datafactory: "@datafactory",
      ...preset(model),
    },
    !matches(example, model),
  )
  const validator = example.doc.validate
  const used = record(validator) && record(validator.params) ? validator.params.used_metric : undefined
  const draft = {
    ...example.doc,
    mate: {
      ...(record(example.doc.mate) && example.doc.mate),
      experiment: name,
      device: "auto",
      epochs: 1,
      federation: {
        rounds: numberFields.epochs.initial,
        strategy: simulationStrategies[0],
        clients: [{ dataset: "" }, { dataset: "" }],
      },
    },
    task: matches(example, task) ? example.doc.task : { type: task.type },
    datafactory: { type: factory.type, params: data },
    model: { type: model.type, name: "model", params },
    validate: {
      type: validate.type,
      params: initialParameters(validate, { used_metric: used, ...preset(validate) }, false),
    },
  }
  return { name, yaml: stringify(draft, { lineWidth: 0 }) }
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
