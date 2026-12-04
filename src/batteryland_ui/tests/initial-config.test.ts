import { describe, expect, it } from "vitest"
import { parse } from "yaml"
import type { Component } from "../src/api/types"
import { initialConfig } from "../src/lib/initial-config"

const types: Array<[string, string]> = [
  ["task", "batteryliferun"],
  ["task", "batterylifefinetune"],
  ["task", "batterylifeevaluate"],
  ["runtime", "accelerator"],
  ["datafactory", "batterylandbatterylifedatasetfactory"],
  ["model", "cpmlp"],
  ["optimizers", "adambuilder"],
  ["schedulers", "onecyclelrbuilder"],
  ["loss", "mse"],
  ["metric", "mape"],
  ["metric", "mae"],
  ["metric", "rmse"],
  ["validate", "batterylifevalidate"],
  ["others", "earlystop"],
]
const components: Component[] = types.map(([scope, type], index) => ({
  id: `component-${index}`,
  provider_commit: "pinned",
  scope,
  type,
  source_hash: `hash-${index}`,
  origin: "builtin",
  resource_ref: null,
  schema: null,
}))

type DefaultConfig = {
  datafactory: { type: string; params: Record<string, unknown> }
  model: { params: Record<string, unknown> }
  optimizers: { params: Record<string, unknown> }
  schedulers: { params: Record<string, unknown> }
  validate: { params: { used_metric: Record<string, string> } }
}

describe("new experiment default config", () => {
  it("includes constructor-required BatteryLife dataset parameters and a matching split name", () => {
    const config = parse(initialConfig(components, "Three batteries")) as DefaultConfig

    expect(config.datafactory.type).toBe("batterylandbatterylifedatasetfactory")
    expect(config.datafactory.params).toMatchObject({
      dataset: "Three batteries",
      eval_cycle_max: 100,
      eval_cycle_min: 1,
      root_path: "datasets/batteryLife",
      seq_len: 1,
      charge_discharge_len: 300,
      early_cycle_threshold: 100,
      weighted_loss: false,
      batch_size: 16,
    })
  })

  it("keeps a complete BatteryLifeRun draft when the catalog is unavailable", () => {
    const config = parse(initialConfig([], "Three batteries")) as DefaultConfig & {
      metric: { type: string }[]
      others: { type: string; name: string; params: { monitor: string } }[]
    }

    expect(config.metric.map((item) => item.type)).toEqual(["mape", "mae", "rmse"])
    expect(config.validate.params.used_metric).toEqual({
      mape: "@mape",
      mae: "@mae",
      rmse: "@rmse",
    })
    expect(config.others).toEqual([
      expect.objectContaining({
        type: "earlystop",
        name: "early_stop",
        params: expect.objectContaining({ monitor: "mape" }),
      }),
    ])
  })

  it("does not replace a missing preferred built-in with an unrelated component", () => {
    const model = components.find((item) => item.scope === "model")
    if (!model) throw new Error("model fixture is missing")
    const alternate = [
      {
        ...model,
        id: "alternate-model",
        type: "externallinear",
      },
    ]
    const config = parse(initialConfig(alternate, "Three batteries")) as {
      model: { type: string }
    }

    expect(config.model.type).toBe("CPMLP")
  })

  it("connects default model, optimizer, scheduler, and validation metrics", () => {
    const config = parse(initialConfig(components, "Three batteries")) as DefaultConfig

    expect(config.model.params).toMatchObject({ d_ff: 256, d_model: 128 })
    expect(config.optimizers.params).toEqual({ model: "@model", lr: "@lr" })
    expect(config.schedulers.params).toEqual({ train_epochs: "@epochs", max_lr: "@lr" })
    expect(config.validate.params.used_metric).toEqual({
      mape: "@mape",
      mae: "@mae",
      rmse: "@rmse",
    })
  })

  it("builds a fine-tune draft with training components but no checkpoint path", () => {
    const config = parse(
      initialConfig(components, "Three batteries", { shape: "finetune" }),
    ) as DefaultConfig & {
      mate: Record<string, unknown>
      task: { type: string }
      loss: { type: string }
      others: { type: string }[]
    }

    expect(config.task.type).toBe("batterylifefinetune")
    expect(config.mate).toMatchObject({ seed: 42, epochs: 100, lr: 0.0001 })
    expect(config.mate.pretrain_path).toBeUndefined()
    expect(config.optimizers.params).toEqual({ model: "@model", lr: "@lr" })
    expect(config.schedulers.params).toEqual({ train_epochs: "@epochs", max_lr: "@lr" })
    expect(config.loss.type).toBe("mse")
    expect(config.others).toHaveLength(1)
    expect(config.validate.params.used_metric).toEqual({
      mape: "@mape",
      mae: "@mae",
      rmse: "@rmse",
    })
  })

  it("builds an evaluate draft without optimizer, scheduler, loss, or early stop", () => {
    const config = parse(initialConfig(components, "Three batteries", { shape: "evaluate" })) as Record<
      string,
      unknown
    > & {
      mate: Record<string, unknown>
      task: { type: string }
      metric: { type: string }[]
      validate: { params: { used_metric: Record<string, string> } }
    }

    expect(config.task.type).toBe("batterylifeevaluate")
    expect(config.mate).not.toHaveProperty("epochs")
    expect(config.mate).not.toHaveProperty("lr")
    expect(config).not.toHaveProperty("optimizers")
    expect(config).not.toHaveProperty("schedulers")
    expect(config).not.toHaveProperty("loss")
    expect(config).not.toHaveProperty("others")
    expect(config.metric.map((item) => item.type)).toEqual(["mape", "mae", "rmse"])
    expect(config.validate.params.used_metric).toEqual({
      mape: "@mape",
      mae: "@mae",
      rmse: "@rmse",
    })
  })

  it("uses an explicitly registered task type for a custom draft", () => {
    const config = parse(initialConfig(components, "Three batteries", { taskType: "mytask" })) as Record<
      string,
      unknown
    > & { task: { type: string } }

    expect(config.task.type).toBe("mytask")
  })
})
