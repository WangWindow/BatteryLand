import { describe, expect, it } from "vitest"
import type { CheckpointBundle, Split, TrainingTask } from "../src/api/types"
import type { CompletionCatalog } from "../src/features/experiment-editor/completion"
import { localDiagnostics } from "../src/features/experiment-editor/diagnostics"
import {
  completionItemsAt,
  createTextDocument,
  hoverContentAt,
  markersForDiagnostics,
  quickFixForDiagnostic,
} from "../src/features/experiment-editor/editor-adapters"
import { validationPayload } from "../src/features/experiment-editor/requests"
import {
  type ComponentDescriptor,
  componentKey,
  type JsonSchema,
  readEnvelope,
} from "../src/features/experiment-editor/schema-model"
import { applyEdits } from "../src/features/experiment-editor/transactions"

const configSchema: JsonSchema = {
  type: "object",
  properties: {
    mate: {
      type: "object",
      description: "实验元数据",
      properties: {
        seed: { type: "integer", description: "随机种子" },
        experiment: { type: "string", description: "运行标识" },
      },
      required: ["seed", "experiment"],
    },
    task: { $ref: "#/definitions/component:task" },
    model: { $ref: "#/definitions/scope:model" },
    datafactory: { $ref: "#/definitions/scope:datafactory" },
  },
  required: ["mate", "task"],
  definitions: {
    "component:task": {
      oneOf: [
        taskSchema("BatteryLifeRun", {}),
        taskSchema("BatteryLifeFederated", {}),
        taskSchema("BatteryLifeFinetune", {}),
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
              },
              required: ["d_ff", "d_model"],
            },
          },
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

function taskSchema(type: string, params: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return {
    title: type,
    type: "object",
    description: type,
    properties: {
      type: { type: "string", default: type },
      params: { type: "object", properties: params, required },
    },
  }
}

const federatedEnvelope: JsonSchema = {
  title: "BatteryLand 实验信封",
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", description: "实验名称。" },
    federated: {
      title: "服务端房间设置",
      type: "object",
      required: ["strategy", "rounds", "local_epochs", "expected_clients"],
      additionalProperties: false,
      properties: {
        strategy: {
          type: "object",
          required: ["name", "parameters"],
          properties: {
            name: { type: "string", description: "聚合策略名称。" },
            parameters: { type: "object", description: "策略参数。" },
          },
        },
        rounds: { type: "integer", minimum: 1 },
        local_epochs: { type: "integer", minimum: 1 },
        expected_clients: { type: "integer", minimum: 2 },
      },
    },
    checkpoint: { type: "string" },
  },
}

const tasks: TrainingTask[] = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { type: "object", properties: {}, required: [], accepts_extra_params: false },
    envelope: federatedEnvelope as unknown as { [key: string]: unknown },
  },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  },
]

const modelDescriptor: ComponentDescriptor = {
  scope: "model",
  type: "CPMLP",
  required: ["d_ff", "d_model"],
  params: [
    { name: "d_ff", annotation: "int", required: true, configurable: true },
    { name: "d_model", annotation: "int", required: true, configurable: true },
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

const checkpoint = {
  id: "checkpoint-1",
  name: "CALCE 权重",
  model: { type: "CPMLP", params: {} },
} as unknown as CheckpointBundle

const catalog: CompletionCatalog = {
  schema: configSchema,
  tasks,
  componentSchemas,
  splits: [split],
  checkpoints: [checkpoint],
  devices: ["cuda:0"],
}

const diagnose = (text: string) => localDiagnostics(text, { schema: configSchema, tasks, componentSchemas })

describe("editor document adapter", () => {
  it("converts between offsets and one-based positions", () => {
    const document = createTextDocument("one\n  two\nthree")
    expect(document.offsetToPosition(0)).toEqual({ lineNumber: 1, column: 1 })
    expect(document.offsetToPosition(4)).toEqual({ lineNumber: 2, column: 1 })
    expect(document.offsetToPosition(6)).toEqual({ lineNumber: 2, column: 3 })
    expect(document.offsetToPosition(10)).toEqual({ lineNumber: 3, column: 1 })
    expect(document.positionToOffset({ lineNumber: 2, column: 3 })).toBe(6)
    expect(document.positionToOffset({ lineNumber: 3, column: 1 })).toBe(10)
    expect(document.positionToOffset({ lineNumber: 99, column: 99 })).toBe(15)
  })
})

describe("completion adapter", () => {
  it("offers task types with their declaration detail and documentation", () => {
    const text = "task:\n  type:"
    const document = createTextDocument(text)
    const list = completionItemsAt(document, text.length, catalog)
    expect(list?.items.map((item) => item.label)).toEqual([
      "BatteryLifeRun",
      "BatteryLifeFederated",
      "BatteryLifeFinetune",
    ])
    const finetune = list?.items[2]
    expect(finetune).toMatchObject({ kind: "task", insertText: " BatteryLifeFinetune" })
    expect(finetune?.detail).toBe("微调 · 需权重")
    const federated = list?.items[1]
    expect(federated?.detail).toBe("联邦训练")
    expect(federated?.range).toEqual({ from: 13, to: 13 })
  })

  it("replaces an existing task type instead of appending", () => {
    const text = "task:\n  type: Battery"
    const document = createTextDocument(text)
    const list = completionItemsAt(document, text.length, catalog)
    expect(list?.items[0]?.insertText).toBe("BatteryLifeRun")
    expect(list?.items[0]?.range).toEqual({ from: 14, to: 21 })
  })

  it("binds a dataset as exact edits for id, version and an existing dataset scalar", () => {
    const text = [
      "batteryland:",
      '  name: "CALCE 基线"',
      "  split:",
      "    id:",
      "    version:",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: old # keep",
      "",
    ].join("\n")
    const document = createTextDocument(text)
    const offset = text.indexOf("  split:") + "  split:".length
    const list = completionItemsAt(document, offset, catalog)
    const item = list?.items.find((candidate) => candidate.label === "CALCE")
    expect(item).toMatchObject({ label: "CALCE", kind: "value", insertText: "" })
    expect(item?.action).toBeUndefined()
    const edits = item?.secondaryEdits ?? []
    expect(edits.length).toBeGreaterThanOrEqual(3)
    const next = applyEdits(text, edits)
    expect(next).toContain("    id: split-1")
    expect(next).toContain("    version: 3")
    expect(next).toContain("dataset: CALCE # keep")
    expect(next).toContain('name: "CALCE 基线"')
    expect(next).not.toContain("BatteryLifeRun")
  })
})

describe("hover adapter", () => {
  it("returns markdown and the token range for a component parameter", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeRun",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_ff: 256",
      "",
    ].join("\n")
    const document = createTextDocument(text)
    const offset = text.lastIndexOf("d_ff") + 1
    const hover = hoverContentAt(document, offset, { schema: configSchema, tasks, componentSchemas })
    expect(hover?.contents).toContain("**model.params.d\\_ff**")
    expect(hover?.contents).toContain("必填")
    expect(hover?.contents).toContain("前馈维度")
    expect(hover?.range.start.lineNumber).toBe(11)
    expect(hover?.range.start.column).toBe(5)
  })
})

describe("marker adapter", () => {
  it("maps diagnostics to marker data and keeps the explanation", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFederated",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_model: 64",
      "",
    ].join("\n")
    const document = createTextDocument(text)
    const diagnostics = diagnose(text)
    const markers = markersForDiagnostics(document, diagnostics)
    const missing = markers.find((marker) => marker.message.includes("CPMLP 缺少"))
    expect(missing?.severity).toBe("error")
    expect(missing?.source).toBe("配置检查")
    expect(missing?.message).toContain("来自组件声明")
    expect(missing?.range.start.lineNumber).toBe(13)
  })
})

describe("quick-fix adapter", () => {
  it("inserts federated setting keys without guessing a value", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFederated",
      "",
    ].join("\n")
    const diagnostic = diagnose(text).find((item) => item.fix?.kind === "insertFederated")
    if (!diagnostic) throw new Error("expected a federated insert fix")
    const fix = quickFixForDiagnostic(text, diagnostic)
    const next = applyEdits(text, fix?.edits ?? [])
    expect(next).toContain("  federated:\n    strategy:\n    rounds:\n    local_epochs:")
    expect(next).toContain("expected_clients:")
    expect(next).not.toContain("fedavg")
    expect(next).not.toMatch(/rounds: \d/)
  })
})

describe("federated request shapes", () => {
  it("sends only the document and checkpoint for a federated experiment", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "  federated:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 2",
      "    local_epochs: 1",
      "    expected_clients: 2",
      "task:",
      "  type: BatteryLifeFederated",
      "",
    ].join("\n")
    expect(validationPayload(readEnvelope(text), text, true)).toEqual({
      config_text: text,
      checkpoint_id: null,
    })
  })
})
