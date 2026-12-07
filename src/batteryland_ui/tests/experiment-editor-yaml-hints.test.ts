import { describe, expect, it } from "vitest"
import type { Component, TrainingTask } from "../src/api/types"
import {
  annotationInfo,
  annotationLiterals,
  defaultHint,
  parameterDetail,
} from "../src/features/experiment-editor/annotations"
import {
  matchCompletion,
  parameterInfoAt,
  referenceCandidates,
} from "../src/features/experiment-editor/completion-items"
import { configDiagnostics } from "../src/features/experiment-editor/config-lint"

function component(scope: string, type: string, params: Component["schema"]): Component {
  return {
    id: `${scope}-${type}`,
    provider_commit: "pinned",
    scope,
    type,
    source_hash: null,
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: params,
  }
}

const components: Component[] = [
  component("model", "CPMLP", {
    params: [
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
  }),
  component("metric", "mape", { params: [] }),
  component("metric", "mae", { params: [] }),
  component("loss", "mse", {
    params: [
      {
        name: "reduction",
        annotation: `Literal["mean", "sum", "none"]`,
        required: false,
        has_default: true,
        default: "mean",
        configurable: true,
      },
    ],
  }),
  component("datafactory", "BatteryLifeDatasetFactory", {
    params: [
      { name: "dataset", annotation: "str", required: true, configurable: true },
      {
        name: "batch_size",
        annotation: "int",
        required: false,
        has_default: true,
        default: 16,
        configurable: true,
      },
    ],
  }),
  component("loss", "L2SP", { params: [] }),
]

const disabledLoss = component("loss", "KDRegularization", { params: [] })
disabledLoss.state = "disabled"

const tasks: TrainingTask[] = [
  { type: "BatteryLifeRun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
]

const catalog = {
  components: [...components, disabledLoss],
  tasks,
  datasetNames: ["CALCE", "MIX large"],
}

const configText = [
  "mate:",
  "  seed: 42",
  "  device: auto",
  "task:",
  "  type: BatteryLifeRun",
  "model:",
  "  type: CPMLP",
  "  name: model",
  "  params:",
  "    d_model: 128",
  "datafactory:",
  "  type: BatteryLifeDatasetFactory",
  "  params:",
  "    dataset: CALCE",
  "loss:",
  "  type: mse",
  "  params:",
  "    reduction: mean",
].join("\n")

describe("annotations", () => {
  it("parses Literal choices including wrappers", () => {
    expect(annotationLiterals(`Literal["mean", "sum"]`)).toEqual(["mean", "sum"])
    expect(annotationLiterals("Optional[Literal[1, 2, 3]]")).toEqual(["1", "2", "3"])
    expect(annotationLiterals("int | None")).toEqual([])
  })

  it("derives the input kind from annotation and value", () => {
    expect(annotationInfo("bool").kind).toBe("boolean")
    expect(annotationInfo("int").kind).toBe("number")
    expect(annotationInfo("float", 0.5).kind).toBe("number")
    expect(annotationInfo("dict[str, int]").kind).toBe("json")
    expect(annotationInfo("str", "x").kind).toBe("text")
    expect(annotationInfo(`Literal["a", "b"]`).kind).toBe("text")
  })

  it("writes a short description only when it adds information", () => {
    expect(annotationInfo(`Literal["mean", "sum"]`).description).toBe("可选值：mean、sum")
    expect(annotationInfo("int").description).toBe("填写数字。")
    expect(annotationInfo("str").description).toBe("")
  })

  it("builds completion detail and placeholders from the schema entry", () => {
    expect(parameterDetail({ required: true, annotation: "int" })).toBe("必填 · int")
    expect(parameterDetail({ has_default: true, default: 16, annotation: "int" })).toBe("int · 默认 16")
    expect(defaultHint({ has_default: true, default: 16 })).toBe("16")
    expect(defaultHint({ has_default: false })).toBeUndefined()
    expect(defaultHint({ has_default: true, default: { a: 1 } })).toBeUndefined()
  })
})

describe("matchCompletion", () => {
  const complete = (text: string) => matchCompletion(text, catalog)

  it("offers document keys while typing at the top level", () => {
    const match = complete("mod")
    expect(match?.options.map((option) => option.label)).toContain("model")
    expect(match?.prefixLength).toBe(3)
  })

  it("offers component types after `type:` inside a scope, enabled first", () => {
    const match = complete(`${configText}\nloss:\n  type: `)
    const labels = match?.options.map((option) => option.label)
    expect(labels).toEqual(["L2SP", "mse", "KDRegularization"])
    expect(match?.options.at(-1)?.detail).toBe("已禁用")
  })

  it("offers task types after `task: type:`", () => {
    const match = complete(`${configText}\ntask:\n  type: `)
    expect(match?.options.map((option) => option.label)).toEqual(["BatteryLifeRun", "BatteryLifeFederated"])
    expect(match?.options[1]?.detail).toBe("联邦训练")
  })

  it("offers parameter names inside a component's params", () => {
    const match = complete(`${configText}\nmodel:\n  type: CPMLP\n  params:\n    d_`)
    expect(match?.options.map((option) => option.label)).toEqual(["d_model", "dropout"])
    // Details read like the structured view: choices and defaults in Chinese,
    // not the raw annotation.
    expect(match?.options[0]?.detail).toBe("必填 · 填写数字")
    expect(match?.options[1]?.detail).toBe("填写数字 · 默认 0")
    const lossMatch = complete(`${configText}\nloss:\n  type: mse\n  params:\n    re`)
    expect(lossMatch?.options.map((option) => option.label)).toEqual(["reduction"])
    expect(lossMatch?.options[0]?.detail).toBe("可选值：mean、sum、none · 默认 mean")
  })

  it("offers Literal values for a parameter value", () => {
    const match = complete(`${configText}\nloss:\n  type: mse\n  params:\n    reduction: `)
    expect(match?.options.map((option) => option.label)).toEqual(["mean", "sum", "none"])
  })

  it("offers dataset names for the datafactory dataset parameter", () => {
    const match = complete(
      `${configText}\ndatafactory:\n  type: BatteryLifeDatasetFactory\n  params:\n    dataset: `,
    )
    expect(match?.options.map((option) => option.label)).toEqual(["CALCE", "MIX large"])
  })

  it("offers document references for @values", () => {
    const match = complete(`${configText}\noptimizers:\n  type: adam\n  params:\n    model: "@`)
    const labels = match?.options.map((option) => option.label) ?? []
    expect(labels).toContain("@model")
    expect(labels).toContain("@seed")
    expect(labels).toContain("@task")
    expect(match?.prefixLength).toBe(2)
  })

  it("gives nothing for free-form values", () => {
    expect(complete(`${configText}\nmate:\n  seed: `)).toBeNull()
    expect(complete(`${configText}\nmodel:\n  type: CPMLP\n  params:\n    unknown_param: 1`)).toBeNull()
  })
})

describe("referenceCandidates", () => {
  it("lists component names and implicit inputs as @labels", () => {
    const labels = referenceCandidates({
      mate: { seed: 1, lr: 0.1 },
      model: { type: "CPMLP", name: "model" },
      metric: [{ type: "mape", name: "mape" }],
    })
    expect(labels).toContain("@model")
    expect(labels).toContain("@mape")
    expect(labels).toContain("@lr")
    expect(labels).toContain("@task")
  })
})

describe("parameterInfoAt", () => {
  it("documents the parameter under the cursor", () => {
    const text = `${configText}\nmodel:\n  type: CPMLP\n  params:\n    d_model: 128\n`
    const pos = text.lastIndexOf("d_model") + 2
    const info = parameterInfoAt(text, pos, components)
    expect(info?.label).toBe("d_model")
    expect(info?.info).toContain("必填")
    expect(info?.info).toContain("int")
    expect(info?.from).toBe(text.lastIndexOf("d_model"))
  })

  it("returns nothing outside known params", () => {
    expect(parameterInfoAt(configText, configText.indexOf("seed") + 1, components)).toBeNull()
    expect(parameterInfoAt(configText, configText.indexOf("type:") + 1, components)).toBeNull()
  })
})

describe("configDiagnostics", () => {
  it("reports syntax errors with a position", () => {
    const diagnostics = configDiagnostics("model: [", catalog)
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]?.severity).toBe("error")
    expect(diagnostics[0]?.from).toBeLessThanOrEqual(8)
  })

  it("marks unknown component types", () => {
    const text = "model:\n  type: CPMLPX\n  params:\n    d_model: 1\n"
    const diagnostics = configDiagnostics(text, catalog)
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]?.severity).toBe("warning")
    expect(diagnostics[0]?.message).toContain("CPMLPX")
    // The marker points at the type value itself, not the whole document.
    expect(text.slice(diagnostics[0].from, diagnostics[0].from + 6)).toBe("CPMLPX")
  })

  it("marks missing required parameters", () => {
    const text = "model:\n  type: CPMLP\n  params:\n    dropout: 0\n"
    const diagnostics = configDiagnostics(text, catalog)
    expect(diagnostics.map((item) => item.message)).toContain("缺少必填参数：d_model。")
  })

  it("marks unresolved @references", () => {
    const text = "model:\n  type: CPMLP\n  params:\n    d_model: '@ghost'\n"
    const diagnostics = configDiagnostics(text, catalog)
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]?.severity).toBe("error")
    expect(diagnostics[0]?.message).toContain("@ghost")
  })

  it("accepts a valid document quietly", () => {
    expect(configDiagnostics(configText, catalog)).toEqual([])
  })
})
