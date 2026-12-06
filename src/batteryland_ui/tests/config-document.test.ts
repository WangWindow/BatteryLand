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
  uniqueComponentName,
  unresolvedReferences,
} from "../src/lib/config-document"

function parse(text: string) {
  const parsed = parseYamlDocument(text)
  expect(parsed.error).toBeNull()
  return parsed
}

describe("YAML document editing", () => {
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
