import { describe, expect, it } from "vitest"
import type { CheckpointBundle, Split, TrainingTask } from "../src/api/types"
import { annotationInfo, parameterDetail } from "../src/features/experiment-editor/annotations"
import { type CompletionCatalog, completionAt } from "../src/features/experiment-editor/completion"
import { localDiagnostics } from "../src/features/experiment-editor/diagnostics"
import { hoverAt } from "../src/features/experiment-editor/hover"
import {
  type ComponentDescriptor,
  componentKey,
  type JsonSchema,
  readEnvelope,
  skeletonFromSchema,
} from "../src/features/experiment-editor/schema-model"
import {
  applyEdits,
  bindCheckpoint,
  bindSplit,
  insertFederatedSettings,
  insertRequiredParams,
  setScalarAtPath,
  setTaskType,
} from "../src/features/experiment-editor/transactions"

const configSchema: JsonSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "Deeplatform 实验配置",
  type: "object",
  properties: {
    mate: {
      type: "object",
      properties: {
        seed: { type: "integer", description: "随机种子" },
        experiment: { type: "string", description: "运行标识" },
      },
      required: ["seed", "experiment"],
      additionalProperties: true,
    },
    task: { $ref: "#/definitions/component:task" },
    model: { $ref: "#/definitions/scope:model" },
    datafactory: { $ref: "#/definitions/scope:datafactory" },
    loss: { $ref: "#/definitions/scope:loss" },
    optimizers: { $ref: "#/definitions/scope:optimizers" },
  },
  patternProperties: {
    "^[mM][oO][dD][eE][lL]$(?![\\s\\S])": { $ref: "#/definitions/scope:model" },
  },
  required: ["mate", "task"],
  additionalProperties: false,
  definitions: {
    "component:task": {
      oneOf: [
        taskSchema("BatteryLifeRun", {}, []),
        taskSchema("BatteryLifeFederated", { strategy: { description: "聚合算法" }, rounds: {} }, [
          "strategy",
          "rounds",
        ]),
        taskSchema("BatteryLifeFinetune", {}, []),
      ],
    },
    "component:model": {
      oneOf: [
        {
          title: "CPMLP",
          type: "object",
          properties: {
            type: { type: "string", default: "CPMLP", description: "已注册的组件类型" },
            name: { type: "string" },
            params: {
              type: "object",
              description: "构造参数；支持 @名称 引用。",
              properties: {
                d_ff: { description: "前馈维度。必填构造参数，无默认值。" },
                d_model: { description: "模型维度。" },
                dropout: { description: "随机失活。默认值：0。" },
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
            name: { type: "string" },
            params: { type: "object", properties: {}, required: [] },
          },
          required: ["type", "params"],
        },
      ],
    },
    "scope:model": {
      anyOf: [
        { $ref: "#/definitions/component:model" },
        { type: "array", items: { $ref: "#/definitions/component:model" } },
      ],
    },
    "component:datafactory": {
      oneOf: [
        {
          title: "BatteryLifeDatasetFactory",
          type: "object",
          properties: {
            type: { type: "string", default: "BatteryLifeDatasetFactory" },
            name: { type: "string" },
            params: {
              type: "object",
              properties: {
                dataset: { description: "数据集名称。" },
                batch_size: { description: "批大小。默认值：16。" },
              },
              required: ["dataset"],
            },
          },
          required: ["type", "params"],
        },
      ],
    },
    "scope:datafactory": {
      anyOf: [
        { $ref: "#/definitions/component:datafactory" },
        { type: "array", items: { $ref: "#/definitions/component:datafactory" } },
      ],
    },
    "component:loss": {
      oneOf: [
        {
          title: "mse",
          type: "object",
          properties: {
            type: { type: "string", default: "mse" },
            name: { type: "string" },
            params: {
              type: "object",
              properties: { reduction: { description: "归约方式。" } },
              required: [],
            },
          },
          required: ["type"],
        },
      ],
    },
    "scope:loss": {
      anyOf: [
        { $ref: "#/definitions/component:loss" },
        { type: "array", items: { $ref: "#/definitions/component:loss" } },
      ],
    },
    "component:optimizers": {
      oneOf: [
        {
          title: "adamBuilder",
          type: "object",
          properties: {
            type: { type: "string", default: "adamBuilder" },
            name: { type: "string" },
            params: { type: "object", properties: { model: {}, lr: {} }, required: ["model", "lr"] },
          },
          required: ["type", "params"],
        },
      ],
    },
    "scope:optimizers": {
      anyOf: [
        { $ref: "#/definitions/component:optimizers" },
        { type: "array", items: { $ref: "#/definitions/component:optimizers" } },
      ],
    },
  },
}

function taskSchema(type: string, params: Record<string, JsonSchema>, required: string[]): JsonSchema {
  return {
    title: type,
    type: "object",
    properties: {
      type: { type: "string", default: type },
      params: { type: "object", properties: params, required },
    },
    required: ["type"],
  }
}

const federatedSettingsSchema: JsonSchema = {
  title: "服务端房间设置",
  type: "object",
  required: ["strategy", "rounds", "local_epochs", "expected_clients"],
  additionalProperties: false,
  properties: {
    strategy: {
      title: "聚合策略",
      description: "由服务端执行的聚合策略。",
      type: "object",
      required: ["name", "parameters"],
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "聚合策略名称。" },
        parameters: { type: "object", description: "策略参数。" },
      },
    },
    rounds: { type: "integer", minimum: 1, description: "联邦轮数。" },
    local_epochs: { type: "integer", minimum: 1, description: "每轮本地训练轮数。" },
    expected_clients: { type: "integer", minimum: 2, description: "需要加入的客户端数量。" },
  },
}

const envelopeSchema: JsonSchema = {
  title: "BatteryLand 实验信封",
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: {
    name: { type: "string", description: "Experiment name." },
    federated: federatedSettingsSchema,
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
    envelope: envelopeSchema as unknown as { [key: string]: unknown },
    federated: {
      runner: "federated",
      strategies: [
        {
          name: "fedavg",
          description: "按样本数加权平均。",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
        {
          name: "fedprox",
          description: "带近端项的 FedAvg。",
          parameters: {
            type: "object",
            properties: { mu: { type: "number", minimum: 0, description: "近端项强度。" } },
            required: ["mu"],
            additionalProperties: false,
          },
        },
      ],
    },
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
    {
      name: "dropout",
      annotation: "float",
      required: false,
      has_default: true,
      default: 0,
      configurable: true,
    },
  ],
  accepts_extra_params: false,
}

const lossDescriptor: ComponentDescriptor = {
  scope: "loss",
  type: "mse",
  required: [],
  params: [
    {
      name: "reduction",
      annotation: `Literal["mean", "sum"]`,
      required: false,
      has_default: true,
      default: "mean",
      configurable: true,
    },
  ],
  accepts_extra_params: false,
}

const componentSchemas: Record<string, ComponentDescriptor> = {
  [componentKey("model", "CPMLP")]: modelDescriptor,
  [componentKey("loss", "mse")]: lossDescriptor,
}

const split: Split = {
  id: "split-1",
  name: "CALCE",
  version: 3,
  execution_ready: true,
  counts: { train: 30, val: 6, test: 6 },
} as unknown as Split

const checkpoint: CheckpointBundle = {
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
  devices: ["cuda:0", "cuda:1"],
}

const completeDocument = [
  "batteryland:",
  "  name: CALCE 实验",
  "  split:",
  "    id: split-1",
  "    version: 3",
  "mate:",
  "  seed: 42",
  "  experiment: calce",
  "  device: auto",
  "task:",
  "  type: BatteryLifeRun",
  "model:",
  "  type: CPMLP",
  "  params:",
  "    d_ff: 256",
  "    d_model: 128",
  "datafactory:",
  "  type: BatteryLifeDatasetFactory",
  "  params:",
  "    dataset: CALCE",
  "    batch_size: 16",
].join("\n")

function completion(text: string, cursor = text.length) {
  return completionAt(text, cursor, catalog)
}

describe("skeleton generation", () => {
  it("writes only the platform envelope, declared mate requirements and task.type", () => {
    expect(skeletonFromSchema(configSchema, true)).not.toContain("split:")
    expect(skeletonFromSchema(configSchema)).toBe(
      [
        "batteryland:",
        '  name: ""',
        "  split:",
        "    id:",
        "    version:",
        "mate:",
        "  seed:",
        "  experiment:",
        "  device: auto",
        "task:",
        "  type:",
        "",
      ].join("\n"),
    )
  })
})

describe("schema-backed completion", () => {
  it("offers declared scopes at the root", () => {
    const result = completion("mod")
    expect(result?.options.map((option) => option.label)).toContain("model")
    expect(result?.from).toBe(0)
  })

  it("offers task types that the tasks endpoint and task declaration agree on", () => {
    const result = completion("task:\n  type: ")
    expect(result?.options.map((option) => option.label)).toEqual([
      "BatteryLifeRun",
      "BatteryLifeFederated",
      "BatteryLifeFinetune",
    ])
    expect(result?.options[1]?.detail).toBe("联邦训练")
    expect(result?.options[2]?.detail).toBe("微调 · 需权重")
  })

  it("offers declared component types and required parameter counts", () => {
    const result = completion("model:\n  type: ")
    expect(result?.options.map((option) => option.label)).toEqual(["CPMLP", "CPTransformer"])
    expect(result?.options[0]).toMatchObject({ detail: "2 项必填", kind: "type" })
  })

  it("offers parameters required-first and hides keys already present", () => {
    const result = completion("model:\n  type: CPMLP\n  params:\n    d_")
    expect(result?.options.map((option) => option.label)).toEqual(["d_ff", "d_model", "dropout"])
    expect(result?.options[0]).toMatchObject({ kind: "param", insert: "d_ff: " })
    const existing = completion("model:\n  type: CPMLP\n  params:\n    d_ff: 1\n    ")
    expect(existing?.options.map((option) => option.label)).toEqual(["d_model", "dropout"])
  })

  it("offers Literal values from the component declaration", () => {
    const result = completion("loss:\n  type: mse\n  params:\n    reduction: ")
    expect(result?.options.map((option) => option.label)).toEqual(["mean", "sum"])
  })

  it("offers auto and resource GPUs for mate.device, never cpu", () => {
    const result = completion("mate:\n  device: ")
    expect(result?.options.map((option) => option.label)).toEqual(["auto", "cuda:0", "cuda:1"])
  })

  it("offers split candidates that bind both id and version", () => {
    const result = completion("batteryland:\n  split: ")
    expect(result?.options[0]).toMatchObject({
      label: "CALCE",
      kind: "value",
      action: { kind: "bindSplit" },
    })
    expect(result?.options[0]?.detail).toContain("v3")
    expect(result?.options[0]?.detail).toContain("id/version")
  })

  it("offers checkpoint candidates that only bind the checkpoint", () => {
    const result = completion("batteryland:\n  checkpoint: ")
    expect(result?.options[0]).toMatchObject({
      label: "checkpoint-1",
      detail: "CALCE 权重 · CPMLP · 只写 checkpoint",
      action: { kind: "bindCheckpoint" },
    })
  })

  it("offers the four batteryland.federated keys from the task envelope", () => {
    const prefix = "batteryland:\n  name: x\n  federated:\n    "
    const text = `${prefix}\ntask:\n  type: BatteryLifeFederated\n`
    const keys = completionAt(text, prefix.length, catalog)
    expect(keys?.options.map((option) => option.label)).toEqual([
      "strategy",
      "rounds",
      "local_epochs",
      "expected_clients",
    ])
    expect(keys?.options[0]?.insert).toBe("strategy: ")
    expect(keys?.options[0]?.info).toContain("聚合策略")
    expect(keys?.options[3]?.detail).toContain("需要加入的客户端数量")
  })

  it("offers strategy names and the selected strategy's parameters", () => {
    const nameText = [
      "batteryland:",
      "  federated:",
      "    strategy:",
      "      name: ",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    const names = completionAt(nameText, nameText.indexOf("name: ") + "name: ".length, catalog)
    expect(names?.options.map((option) => option.label)).toEqual(["fedavg", "fedprox"])
    expect(names?.options[1]?.detail).toBe("近端联邦平均（FedProx）")

    const paramText = [
      "batteryland:",
      "  federated:",
      "    strategy:",
      "      name: fedprox",
      "      parameters:",
      "        ",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    const offset = paramText.indexOf("        \n") + "        ".length
    const params = completionAt(paramText, offset, catalog)
    expect(params?.options.map((option) => option.label)).toEqual(["mu"])
    expect(params?.options[0]?.required).toBe(true)
    expect(params?.options[0]?.insert).toBe("mu: ")
  })

  it("does not offer a dataset for a federated experiment", () => {
    const text = "batteryland:\n  split: \ntask:\n  type: BatteryLifeFederated\n"
    expect(completionAt(text, text.indexOf("split: ") + "split: ".length, catalog)).toBeNull()
  })
})

describe("local diagnostics", () => {
  const diagnose = (text: string) => localDiagnostics(text, { schema: configSchema, tasks, componentSchemas })

  it("reports missing required component parameters with an insert fix", () => {
    const text = `${completeDocument.replace("    d_ff: 256\n", "")}`
    const diagnostics = diagnose(text)
    const missing = diagnostics.find((item) => item.message.includes("CPMLP 缺少"))
    expect(missing?.message).toBe("CPMLP 缺少 1 项必填参数")
    expect(missing?.fix).toEqual({ kind: "insertParams", path: ["model"], names: ["d_ff"] })
  })

  it("reports unknown component types at the type token", () => {
    const text = `${completeDocument}\n`.replace("type: CPMLP", "type: CPMLPX")
    const diagnostics = diagnose(text)
    const unknown = diagnostics.find((item) => item.message.includes("CPMLPX"))
    expect(unknown?.severity).toBe("warning")
    expect(text.slice(unknown?.from, unknown?.to)).toBe("CPMLPX")
  })

  it("reports required task parameters and unresolved references", () => {
    const text = [
      "batteryland:",
      "  name: 微调实验",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy: { name: fedavg }",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_ff: '@ghost'",
      "    d_model: 64",
    ].join("\n")
    const messages = diagnose(text).map((item) => item.message)
    expect(messages).toContain("联邦任务的 task 不需要参数。")
    expect(messages).toContain("未定义的 @引用：@ghost")
  })

  it("lints envelope fields without flagging empty skeleton placeholders", () => {
    expect(diagnose(skeletonFromSchema(configSchema))).toEqual([])
    const text = [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "  unsupported: null",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeRun",
    ].join("\n")
    const messages = diagnose(text).map((item) => item.message)
    expect(messages).toContain("batteryland 不支持字段 unsupported。")
  })

  it("rejects a dataset and room settings in the wrong task", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "  federated:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 3",
      "    local_epochs: 1",
      "    expected_clients: 2",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    expect(diagnose(text).map((item) => item.message)).toContain(
      "联邦实验不选择数据集；每个客户端加入时自己选择数据集。",
    )

    const emptySplit = text.replace("  split:\n    id: split-1\n    version: 3\n", "  split:\n")
    expect(diagnose(emptySplit).map((item) => item.message)).toContain(
      "联邦实验不选择数据集；每个客户端加入时自己选择数据集。",
    )

    const ordinary = text.replace("type: BatteryLifeFederated", "type: BatteryLifeRun")
    expect(diagnose(ordinary).map((item) => item.message)).toContain(
      "batteryland.federated 只能用于联邦训练任务。",
    )
  })

  it("rejects a cpu device locally with the GPU reason", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "  device: cpu",
      "task:",
      "  type: BatteryLifeRun",
    ].join("\n")
    const diagnostics = diagnose(text)
    const device = diagnostics.find((item) => item.message.includes("mate.device 不能填 cpu"))
    expect(device?.severity).toBe("error")
    expect(text.slice(device?.from, device?.to)).toBe("cpu")
  })

  it("asks federated tasks for a federated split and checkpoint tasks for a checkpoint", () => {
    const text = [
      "batteryland:",
      "  name: 实验",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFinetune",
    ].join("\n")
    const diagnostics = diagnose(text)
    expect(diagnostics.some((item) => item.message.includes("batteryland.checkpoint"))).toBe(true)
    expect(diagnostics.some((item) => item.fix?.kind === "checkpoint")).toBe(true)
  })

  it("asks for batteryland.federated from the task envelope and inserts empty keys", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    const diagnostics = diagnose(text)
    const missing = diagnostics.find((item) => item.fix?.kind === "insertFederated")
    expect(missing?.message).toBe("联邦任务需要在 batteryland.federated 里写服务端房间设置。")
    expect(missing?.fix).toEqual({
      kind: "insertFederated",
      names: ["strategy", "rounds", "local_epochs", "expected_clients"],
    })

    const names = ["strategy", "rounds", "local_epochs", "expected_clients"]
    const inserted = applyEdits(text, insertFederatedSettings(text, names))
    expect(inserted).toContain("  federated:\n    strategy:\n    rounds:\n    local_epochs:")
    expect(inserted).not.toContain("fedavg")
    expect(inserted).not.toContain("rounds: 3")
  })

  it("derives missing room settings, nested keys and ranges from the envelope", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "  federated:",
      "    strategy: {}",
      "    rounds: 0",
      "    local_epochs: 1",
      "    expected_clients: 1",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    const diagnostics = diagnose(text)
    expect(diagnostics.some((item) => item.fix?.kind === "insertFederated")).toBe(false)
    expect(diagnostics.some((item) => item.message.includes("rounds 不能小于 1"))).toBe(true)
    expect(diagnostics.some((item) => item.message.includes("expected_clients 不能小于 2"))).toBe(true)
    expect(diagnostics.some((item) => item.message.includes("strategy.name 是必填项"))).toBe(true)
    expect(diagnostics.some((item) => item.message.includes("strategy.parameters 是必填项"))).toBe(true)
  })
})

describe("hover data", () => {
  it("describes a component parameter from the component schema", () => {
    const text = `${completeDocument}\n`
    const position = text.indexOf("d_ff")
    const info = hoverAt(text, position + 1, {
      schema: configSchema,
      tasks,
      componentSchemas,
    })
    expect(info?.title).toBe("model.params.d_ff")
    expect(info?.body).toContain("必填")
    expect(info?.body).toContain("整")
    expect(info?.body).toContain("前馈维度")
  })

  it("describes the selected task and the split envelope", () => {
    const text = `${completeDocument}\n`
    const taskHover = hoverAt(text, text.indexOf("BatteryLifeRun") + 1, {
      schema: configSchema,
      tasks,
      componentSchemas,
    })
    expect(taskHover?.body).toContain("训练")
    const splitHover = hoverAt(text, text.indexOf("split-1") + 1, {
      schema: configSchema,
      tasks,
      componentSchemas,
    })
    expect(splitHover?.body).toContain("同时写入")
  })

  it("describes the server room settings and the strategy choices in hover", () => {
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
    const info = hoverAt(text, text.indexOf("federated") + 1, {
      schema: configSchema,
      tasks,
      componentSchemas,
    })
    expect(info?.title).toBe("batteryland.federated")
    expect(info?.body).toContain("服务端房间设置")
    expect(info?.body).toContain("数据集由每个客户端加入时自己选择")

    const nameInfo = hoverAt(text, text.indexOf("fedavg") + 1, {
      schema: configSchema,
      tasks,
      componentSchemas,
    })
    expect(nameInfo?.title).toBe("batteryland.federated.strategy.name")
    expect(nameInfo?.body).toContain("fedprox")
  })
})

describe("precise binding transactions", () => {
  const withDataset = [
    "batteryland:",
    '  name: ""',
    "  split:",
    "    id:",
    "    version:",
    "mate:",
    "  seed:",
    "  experiment:",
    "  device: auto",
    "datafactory:",
    "  type: BatteryLifeDatasetFactory",
    "  params:",
    "    dataset: old # keep this comment",
    "    batch_size: 16",
    "task:",
    "  type:",
    "",
  ].join("\n")

  it("writes split id/version and only the existing dataset scalar", () => {
    const binding = bindSplit(withDataset, { split, version: split.version })
    const next = applyEdits(withDataset, binding.edits)
    expect(next).toContain("    id: split-1")
    expect(next).toContain("    version: 3")
    expect(next).toContain("    dataset: CALCE # keep this comment")
    expect(next).toContain('  name: ""')
    expect(binding.setsDataset).toBe(true)
  })

  it("never creates datafactory or a dataset key", () => {
    const skeleton = skeletonFromSchema(configSchema)
    const next = applyEdits(skeleton, bindSplit(skeleton, { split, version: split.version }).edits)
    expect(next).not.toContain("datafactory")
    expect(next).not.toContain("dataset:")
  })

  it("writes only batteryland.checkpoint", () => {
    const next = applyEdits(completeDocument, bindCheckpoint(completeDocument, checkpoint.id))
    expect(next).toContain("  checkpoint: checkpoint-1")
    expect(next.replace("  checkpoint: checkpoint-1\n", "")).toBe(completeDocument)
  })

  it("inserts missing federated settings as empty keys only", () => {
    const next = applyEdits(withDataset, insertFederatedSettings(withDataset, ["strategy", "rounds"]))
    expect(next).toContain("  federated:\n    strategy:\n    rounds:")
    expect(next).not.toContain("fedavg")
    expect(next).not.toContain("rounds: 3")
    expect(next).toContain("    dataset: old # keep this comment")
  })

  it("adds only the still-missing settings under an existing federated block", () => {
    const text = [
      "batteryland:",
      "  name: x",
      "  federated:",
      "    rounds:",
      "    local_epochs: 1",
      "task:",
      "  type: BatteryLifeFederated",
      "",
    ].join("\n")
    const next = applyEdits(
      text,
      insertFederatedSettings(text, ["rounds", "local_epochs", "expected_clients"]),
    )
    expect(next).toContain("    rounds:\n    local_epochs: 1\n    expected_clients:\n")
    expect(next.match(/rounds:/g)).toHaveLength(1)
    expect(next.match(/local_epochs:/g)).toHaveLength(1)
  })

  it("changes only task.type and inserts required parameter stubs", () => {
    const changed = applyEdits(completeDocument, setTaskType(completeDocument, "BatteryLifeFederated"))
    expect(changed).toContain("type: BatteryLifeFederated")
    expect(changed).toContain("datafactory:")
    expect(changed).toContain("d_ff: 256")

    const stubbed = applyEdits(
      changed,
      insertRequiredParams(changed, { path: ["task"], names: ["strategy", "rounds"] }),
    )
    expect(stubbed).toContain("  params:\n    strategy:\n    rounds:")
  })

  it("adds an existing key only when the split itself is absent", () => {
    const text = "batteryland:\n  name: x\nmate:\n  seed: 1\n"
    const next = applyEdits(text, setScalarAtPath(text, ["batteryland", "split", "id"], "split-2"))
    expect(next).toBe("batteryland:\n  name: x\n  split:\n    id: split-2\nmate:\n  seed: 1\n")
  })
})

describe("annotations", () => {
  it("formats declaration text without provider defaults", () => {
    expect(annotationInfo("bool").kind).toBe("boolean")
    expect(annotationInfo("int").kind).toBe("integer")
    expect(annotationInfo(`Literal["mean", "sum"]`).description).toBe("可选值：mean、sum")
    expect(parameterDetail({ name: "d_model", annotation: "int", required: true })).toBe("必填 · 填写整数")
    expect(parameterDetail({ name: "batch_size", annotation: "int", has_default: true, default: 16 })).toBe(
      "填写整数 · 默认 16",
    )
  })
})

describe("envelope reading", () => {
  it("reads the current binding without rewriting the text", () => {
    expect(readEnvelope(completeDocument)).toMatchObject({
      name: "CALCE 实验",
      split: { id: "split-1", version: 3 },
      hasSplit: true,
      federated: null,
      hasFederated: false,
      checkpoint: "",
      taskType: "BatteryLifeRun",
    })
  })

  it("reads computed federated settings alongside the base split", () => {
    const text = [
      "batteryland:",
      "  name: 联邦实验",
      "  split:",
      "    id: split-1",
      "    version: 3",
      "  federated:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 2",
      "    local_epochs: 1",
      "    expected_clients: 2",
      "task:",
      "  type: BatteryLifeFederated",
    ].join("\n")
    expect(readEnvelope(text)).toMatchObject({
      split: { id: "split-1", version: 3 },
      hasSplit: true,
      hasFederated: true,
      federated: {
        strategy: { name: "fedavg", parameters: {} },
        rounds: 2,
        local_epochs: 1,
        expected_clients: 2,
      },
      taskType: "BatteryLifeFederated",
    })
  })
})
