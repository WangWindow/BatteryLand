import { describe, expect, it } from "vitest"
import type { Split, TrainingTask } from "../src/api/types"
import { candidatesAt } from "../src/features/experiment-editor/candidates"
import type { CompletionCatalog } from "../src/features/experiment-editor/completion"
import { localDiagnostics } from "../src/features/experiment-editor/diagnostics"
import {
  completionItemEdits,
  completionItemsAt,
  createTextDocument,
  quickFixesAt,
} from "../src/features/experiment-editor/editor-adapters"
import {
  type ComponentDescriptor,
  componentKey,
  type JsonSchema,
} from "../src/features/experiment-editor/schema-model"
import { applyEdits } from "../src/features/experiment-editor/transactions"

const configSchema: JsonSchema = {
  type: "object",
  properties: {
    task: { $ref: "#/definitions/component:task" },
    model: { $ref: "#/definitions/scope:model" },
    datafactory: { $ref: "#/definitions/scope:datafactory" },
  },
  required: ["task"],
  definitions: {
    "component:task": {
      oneOf: [
        taskSchema("BatteryLifeRun"),
        taskSchema("BatteryLifeFinetune"),
        taskSchema("BatteryLifeFederated"),
      ],
    },
    "component:model": {
      oneOf: [
        {
          title: "CPMLP",
          type: "object",
          description: "卷积 MLP 模型。",
          properties: {
            type: { type: "string", default: "CPMLP" },
            params: {
              type: "object",
              properties: {
                d_ff: { description: "前馈维度。" },
                d_model: { description: "模型维度。" },
                dropout: { description: "随机失活。" },
                patience: { description: "耐心轮数。" },
              },
              required: ["d_ff", "d_model"],
            },
          },
          required: ["type", "params"],
        },
        {
          title: "CPTransformer",
          type: "object",
          properties: {
            type: { type: "string", default: "CPTransformer" },
            params: { type: "object", properties: {}, required: [] },
          },
          required: ["type", "params"],
        },
      ],
    },
    "scope:model": { anyOf: [{ $ref: "#/definitions/component:model" }] },
    "component:datafactory": {
      oneOf: [
        {
          title: "BatteryLifeDatasetFactory",
          type: "object",
          properties: {
            type: { type: "string", default: "BatteryLifeDatasetFactory" },
            params: {
              type: "object",
              properties: { dataset: { description: "数据集名称。" } },
              required: ["dataset"],
            },
          },
        },
      ],
    },
    "scope:datafactory": { anyOf: [{ $ref: "#/definitions/component:datafactory" }] },
  },
}

function taskSchema(type: string): JsonSchema {
  return {
    title: type,
    type: "object",
    properties: {
      type: { type: "string", default: type },
      params: { type: "object", properties: {}, required: [] },
    },
  }
}

const tasks: TrainingTask[] = ["BatteryLifeRun", "BatteryLifeFinetune", "BatteryLifeFederated"].map(
  (type) => ({
    type,
    kind: type === "BatteryLifeFederated" ? "federated" : "train",
    requires_checkpoint: type === "BatteryLifeFinetune",
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  }),
) as TrainingTask[]

const modelDescriptor: ComponentDescriptor = {
  scope: "model",
  type: "CPMLP",
  required: ["d_ff", "d_model"],
  params: [
    { name: "d_ff", annotation: "int", required: true, configurable: true },
    { name: "d_model", annotation: "int", required: true, configurable: true },
    {
      name: "dropout",
      annotation: "float",
      required: false,
      has_default: true,
      default: 0,
      configurable: true,
    },
    {
      name: "patience",
      annotation: "int",
      required: false,
      has_default: true,
      default: 5,
      configurable: true,
    },
  ],
  accepts_extra_params: false,
}

const componentSchemas: Record<string, ComponentDescriptor> = {
  [componentKey("model", "CPMLP")]: modelDescriptor,
}

const split = {
  id: "split-1",
  name: "CALCE",
  version: 3,
  execution_ready: true,
  counts: { train: 30, val: 6, test: 6 },
} as unknown as Split

const catalog: CompletionCatalog = {
  schema: configSchema,
  tasks,
  componentSchemas,
  splits: [split],
  checkpoints: [],
  devices: ["cuda:0"],
}

const diagnose = (text: string) => localDiagnostics(text, { schema: configSchema, tasks, componentSchemas })

describe("candidates at the cursor", () => {
  it("lists task types and accepts exactly the popup item", () => {
    const text = "task:\n  type:"
    const document = createTextDocument(text)
    const result = candidatesAt(document, text.length, catalog)
    expect(result.items.map((item) => item.label)).toEqual([
      "BatteryLifeRun",
      "BatteryLifeFinetune",
      "BatteryLifeFederated",
    ])
    const candidate = result.items[1]
    expect(candidate?.detail).toContain("需权重")
    const popup = completionItemsAt(document, text.length, catalog)?.items[1]
    expect(candidate?.item).toEqual(popup)
    expect(applyEdits(text, completionItemEdits(candidate?.item))).toBe("task:\n  type: BatteryLifeFinetune")
  })

  it("lists component types of the scope at model.type", () => {
    const text = "model:\n  type:"
    const result = candidatesAt(createTextDocument(text), text.length, catalog)
    expect(result.items.map((item) => item.label)).toEqual(["CPMLP", "CPTransformer"])
    expect(result.items[0]?.detail).toContain("2 项必填")
    expect(result.fix).toBeNull()
  })

  it("puts missing required parameters first with markers and the lightbulb fix", () => {
    const text = "model:\n  type: CPMLP\n  params:\n    dropout: 0\n"
    const offset = text.indexOf("params:") + "params".length
    const document = createTextDocument(text)
    const diagnostics = diagnose(text)
    const result = candidatesAt(document, offset, catalog, diagnostics)
    expect(result.items.map((item) => item.label)).toEqual(["d_ff", "d_model", "patience"])
    expect(result.items[0]).toMatchObject({ required: true })
    expect(result.items[1]).toMatchObject({ required: true })
    expect(result.items[2]).toMatchObject({ required: false })
    expect(result.items[0]?.detail).toContain("填写整数")
    expect(result.items[0]?.detail).toContain("前馈维度")
    expect(result.items[2]?.detail).toContain("默认 5")

    expect(result.fix?.title).toBe("插入 2 个必填项")
    const lightbulb = quickFixesAt(document, offset, diagnostics).find(
      (action) => action.title === "插入 2 个必填项",
    )
    expect(result.fix?.action).toEqual(lightbulb)
    const next = applyEdits(text, result.fix?.action.edits ?? [])
    expect(next).toBe("model:\n  type: CPMLP\n  params:\n    dropout: 0\n    d_ff:\n    d_model:\n")
    expect(next).not.toContain("d_ff: ")
  })

  it("applies split bindings through their multi-range edits", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: old",
    ].join("\n")
    const offset = text.indexOf("  split:") + "  split:".length
    const result = candidatesAt(createTextDocument(text), offset, catalog)
    expect(result.items[0]?.label).toBe("CALCE")
    const next = applyEdits(text, completionItemEdits(result.items[0]?.item))
    expect(next).toContain("    id: split-1")
    expect(next).toContain("    version: 3")
    expect(next).toContain("    dataset: CALCE")
  })

  it("keeps the legacy federated confirmation instead of editing the text", () => {
    const text = ["batteryland:", "  name: CALCE", "  federated_split: fed-1", "  split:"].join("\n")
    const offset = text.indexOf("  split:") + "  split:".length
    const result = candidatesAt(createTextDocument(text), offset, catalog)
    expect(result.items[0]?.item.action).toMatchObject({ kind: "bindSplit" })
    expect(completionItemEdits(result.items[0]?.item)).toEqual([])
  })

  it("offers missing required keys at the component entry and inserts one key safely", () => {
    const text = "model:\n  type: CPMLP\n"
    const offset = text.indexOf("model:") + 2
    const result = candidatesAt(createTextDocument(text), offset, catalog, diagnose(text))
    expect(result.items.map((item) => item.label)).toEqual(["d_ff", "d_model", "params"])
    expect(result.items[0]).toMatchObject({ required: true })
    expect(result.fix?.title).toBe("插入 2 个必填项")
    const next = applyEdits(text, completionItemEdits(result.items[0]?.item))
    expect(next).toBe("model:\n  type: CPMLP\n  params:\n    d_ff:\n")
    expect(next).not.toContain("d_ff: ")
  })

  it("returns an empty list and no fix for a position without candidates", () => {
    const text = "batteryland:\n  name: CALCE\n"
    const offset = text.indexOf("CALCE") + 2
    const result = candidatesAt(createTextDocument(text), offset, catalog)
    expect(result.items).toEqual([])
    expect(result.fix).toBeNull()
  })
})
