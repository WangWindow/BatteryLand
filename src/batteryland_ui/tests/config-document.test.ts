import { describe, expect, it } from "vitest"
import {
  addComponent,
  collectComponentNames,
  collectReferences,
  duplicateComponentNames,
  normalizeConfigText,
  normalizeDataFactoryAlias,
  parseYamlDocument,
  renameReferences,
  serializeYaml,
  setComponentParam,
  setDatasetInDocument,
  setLinkedComponentParam,
  uniqueComponentName,
  unresolvedReferences,
} from "../src/lib/config-document"

function parse(text: string) {
  const parsed = parseYamlDocument(text)
  expect(parsed.error).toBeNull()
  return parsed
}

describe("linked component parameters", () => {
  const base = `model:
  type: CPMLP
  name: model
  params:
    charge_discharge_length: 300
    early_cycle_threshold: 100
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: CALCE
    charge_discharge_len: 300
    early_cycle_threshold: 100
    batch_size: 16
`

  function edit(scope: string, name: string, value: unknown) {
    const { document } = parse(base)
    setLinkedComponentParam(document, scope, null, name, value)
    return parseYamlDocument(serializeYaml(document)).value as Record<string, Record<string, unknown>>
  }

  it("keeps the data-factory length and the model length in step, both ways", () => {
    const forward = edit("datafactory", "charge_discharge_len", 200)
    expect((forward.model.params as Record<string, unknown>).charge_discharge_length).toBe(200)
    expect((forward.datafactory.params as Record<string, unknown>).charge_discharge_len).toBe(200)

    const backward = edit("model", "charge_discharge_length", 512)
    expect((backward.datafactory.params as Record<string, unknown>).charge_discharge_len).toBe(512)
  })

  it("keeps the shared early-cycle threshold in step", () => {
    const fromFactory = edit("datafactory", "early_cycle_threshold", 50)
    expect((fromFactory.model.params as Record<string, unknown>).early_cycle_threshold).toBe(50)
    const fromModel = edit("model", "early_cycle_threshold", 80)
    expect((fromModel.datafactory.params as Record<string, unknown>).early_cycle_threshold).toBe(80)
  })

  it("does not invent a field on a target that does not use it", () => {
    const text = base.replace("    charge_discharge_length: 300\n", "")
    const { document } = parse(text)
    setLinkedComponentParam(document, "datafactory", null, "charge_discharge_len", 200)
    const value = parseYamlDocument(serializeYaml(document)).value as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(value.model.params as object, "charge_discharge_length")).toBe(false)
  })

  it("leaves unlinked parameters alone", () => {
    const edited = edit("datafactory", "batch_size", 32)
    expect((edited.model.params as Record<string, unknown>).charge_discharge_length).toBe(300)
    expect((edited.datafactory.params as Record<string, unknown>).batch_size).toBe(32)
  })
})

describe("YAML document editing", () => {
  it("creates a params map from scratch that accepts further nested writes", () => {
    const { document } = parse("loss:\n  type: mse\n")
    setComponentParam(document, "loss", null, "reduction", "sum")
    expect(serializeYaml(document)).toContain("reduction: sum")

    // A second write into the freshly created map must not throw.
    setComponentParam(document, "loss", null, "weight", 2)
    const output = serializeYaml(document)
    expect(output).toContain("reduction: sum")
    expect(output).toContain("weight: 2")
  })

  it("preserves comments, unknown fields and the existing list shape when a param is edited", () => {
    const { document } = parse(`# experiment header
mate:
  seed: 1
  device: auto
custom:
  type: ghost # keep unknown field
  params:
    x: 1
metric:
  - type: mape # first metric
    params:
      k: 0.1
`)
    setComponentParam(document, "metric", 0, "k", 0.2)
    const output = serializeYaml(document)

    expect(output).toContain("# experiment header")
    expect(output).toContain("# keep unknown field")
    expect(output).toContain("# first metric")
    expect(output).toContain("custom:")
    expect(output).toContain("x: 1")
    const value = document.toJS() as {
      metric: { params: { k: number } }[]
      custom: { type: string }
    }
    expect(value.metric[0]?.params.k).toBe(0.2)
    expect(value.metric).toHaveLength(1)
    expect(value.custom.type).toBe("ghost")
  })

  it("promotes a singleton by moving its AST node and materializes its effective name", () => {
    const { document } = parse(`# section
model: # model node
  type: cpmlp
  params:
    d: 1 # model param
`)
    addComponent(document, "model", { type: "mlp", name: "secondary", params: {} })
    const value = document.toJS() as {
      model: { type: string; name?: string; params: { d?: number } }[]
    }
    const output = serializeYaml(document)

    expect(value.model).toHaveLength(2)
    expect(value.model[0]).toMatchObject({ type: "cpmlp", name: "model", params: { d: 1 } })
    expect(output).toContain("# section")
    expect(output).toContain("# model param")
  })

  it("only treats component and task params as reference positions", () => {
    const value = parse(`mate:
  seed: 1
  note: "@model"
model:
  type: cpmlp
  params: {}
metric:
  - type: mape
    params:
      k: 0.1
      model: "@model"
task:
  type: run
  params:
    seed: "@seed"
    task_ref: "@task"
    runtime_ref: "@__experiment_path__"
    missing: "@missing"
`).value

    expect([...collectReferences(value).keys()].sort()).toEqual([
      "__experiment_path__",
      "missing",
      "model",
      "seed",
      "task",
    ])
    expect(unresolvedReferences(value)).toEqual(["missing"])
  })

  it("renames references in component and task params but not mate literals", () => {
    const { document } = parse(`mate:
  seed: 1
  note: "@model"
model:
  type: cpmlp
  params: {}
metric:
  - type: mape
    params:
      model: "@model"
task:
  type: run
  params:
    target: "@model"
`)
    renameReferences(document, "model", "model_v2")
    const value = document.toJS() as {
      mate: { note: string }
      metric: { params: { model: string } }[]
      task: { params: { target: string } }
    }

    expect(value.mate.note).toBe("@model")
    expect(value.metric[0]?.params.model).toBe("@model_v2")
    expect(value.task.params.target).toBe("@model_v2")
  })

  it("updates only recognized BatteryLife data factories", () => {
    const { document } = parse(`datafactory:
  - type: ExternalFactory
    params:
      dataset: keep
  - type: BatteryLifeDatasetFactory
    params:
      dataset: old
`)
    setDatasetInDocument(document, "new")
    const value = document.toJS() as {
      datafactory: { type: string; params: { dataset: string } }[]
    }

    expect(value.datafactory[0]).toMatchObject({
      type: "ExternalFactory",
      params: { dataset: "keep" },
    })
    expect(value.datafactory[1]).toMatchObject({
      type: "BatteryLifeDatasetFactory",
      params: { dataset: "new" },
    })
  })

  it("rewrites a retired BatteryLand factory name to DeepPlatform's factory", () => {
    const text = `datafactory:
  - type: BatteryLandBatteryLifeDatasetFactory
    params:
      dataset: custom
  - type: BatteryLifeXQDateset
    params:
      dataset: custom
`
    const { document } = parse(text)

    expect(normalizeDataFactoryAlias(document)).toBe(true)
    const value = document.toJS() as { datafactory: { type: string }[] }
    expect(value.datafactory.map((item) => item.type)).toEqual([
      "BatteryLifeDatasetFactory",
      "BatteryLifeXQDateset",
    ])
    expect(normalizeConfigText(text)).toContain("type: BatteryLifeDatasetFactory")
    expect(normalizeConfigText(text)).not.toContain("BatteryLandBatteryLifeDatasetFactory")
  })

  it("keeps config text and provider factories unchanged", () => {
    const text = `datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: custom
`

    expect(normalizeConfigText(text)).toBe(text)
  })

  it("derives unique names from the effective component names", () => {
    const value = parse(`metric:
  - type: mae
  - type: mae
    name: mae_2
model:
  type: cpmlp
`).value

    expect(collectComponentNames(value)).toEqual(["mae", "mae_2", "model"])
    expect([...duplicateComponentNames(value)]).toEqual([])
    expect(uniqueComponentName(value, "mae")).toBe("mae_3")
  })
})
