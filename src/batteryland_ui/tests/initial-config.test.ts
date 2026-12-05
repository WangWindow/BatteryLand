import { describe, expect, it } from "vitest"
import { parse, stringify } from "yaml"
import type { Component } from "../src/api/types"
import { convertConfigShape, initialConfig } from "../src/lib/initial-config"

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
  state: "enabled",
  referenced_by: 0,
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

  it("builds an LPFT draft with the two stages and their named components", () => {
    const config = parse(
      initialConfig(components, "Three batteries", { shape: "lpft", taskType: "lpft" }),
    ) as Record<string, unknown> & {
      mate: Record<string, unknown>
      task: { type: string; params: Record<string, unknown> }
      optimizers: Array<{ type: string; name: string; params: Record<string, unknown> }>
      schedulers: Array<{ type: string; name: string; params: Record<string, unknown> }>
      loss: { type: string }
      others: Array<{ type: string; name: string; params: Record<string, unknown> }>
      datafactory: { params: Record<string, unknown> }
      model: { params: Record<string, unknown> }
    }

    expect(config.task).toEqual({
      type: "lpft",
      params: { lp_epochs: 10, ft_epochs: "@epochs" },
    })
    expect(config.mate).toMatchObject({ seed: 42, epochs: 100, lr: 0.0001 })
    expect(config.mate.pretrain_path).toBeUndefined()
    expect(config.optimizers).toEqual([
      {
        type: "adambuilder",
        name: "optimizer_LP",
        params: { model: "@model", lr: 0.001, used_parameters: ["head_output"] },
      },
      {
        type: "adambuilder",
        name: "optimizer_FT",
        params: { model: "@model", lr: "@lr", used_parameters: "ALL" },
      },
    ])
    expect(config.schedulers).toEqual([
      {
        type: "onecyclelrbuilder",
        name: "scheduler_LP",
        params: { train_epochs: 10, max_lr: 0.001 },
      },
      {
        type: "onecyclelrbuilder",
        name: "scheduler_FT",
        params: { train_epochs: "@epochs", max_lr: "@lr" },
      },
    ])
    expect(config.loss).toEqual({ type: "mse" })
    expect(config.others.map((item) => item.name)).toEqual(["early_stop_LP", "early_stop_FT"])
    expect(config.others[0].params.monitor).toBe("mape")
    expect(config.datafactory.params).toMatchObject({
      dataset: "Three batteries",
      root_path: "datasets/batteryLife",
    })
    expect(config.model.params).toMatchObject({ d_model: 128 })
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

describe("task shape conversion", () => {
  it("keeps shared values when an edited training draft becomes an evaluation draft", () => {
    const source = parse(initialConfig(components, "Three batteries")) as DefaultConfig & {
      mate: Record<string, unknown>
      task: { type: string }
      metric: { type: string }[]
    }
    source.mate = { ...source.mate, seed: 7, device: "cuda:0", epochs: 33, lr: 0.5 }
    source.datafactory.params.batch_size = 4
    source.model.params.d_model = 64

    const config = parse(
      convertConfigShape(stringify(source), components, "Three batteries", {
        shape: "evaluate",
        taskType: "BatteryLifeEvaluate",
      }),
    ) as DefaultConfig & {
      mate: Record<string, unknown>
      task: { type: string }
      optimizers?: unknown
      schedulers?: unknown
      loss?: unknown
      others?: unknown
    }

    expect(config.task.type).toBe("BatteryLifeEvaluate")
    expect(config.mate).toMatchObject({ seed: 7, device: "cuda:0" })
    expect(config.mate).not.toHaveProperty("epochs")
    expect(config.mate).not.toHaveProperty("lr")
    expect(config.datafactory.params).toMatchObject({ dataset: "Three batteries", batch_size: 4 })
    expect(config.model.params).toMatchObject({ d_model: 64 })
    expect(config).not.toHaveProperty("optimizers")
    expect(config).not.toHaveProperty("schedulers")
    expect(config).not.toHaveProperty("loss")
    expect(config).not.toHaveProperty("others")
  })

  it("adds the training sections back when an evaluation draft becomes fine-tune", () => {
    const evaluate = initialConfig(components, "Three batteries", { shape: "evaluate" })

    const config = parse(
      convertConfigShape(evaluate, components, "Three batteries", {
        shape: "finetune",
        taskType: "BatteryLifeFinetune",
      }),
    ) as DefaultConfig & {
      mate: Record<string, unknown>
      task: { type: string }
      loss: { type: string }
      others: { type: string }[]
    }

    expect(config.task.type).toBe("BatteryLifeFinetune")
    expect(config.mate).toMatchObject({ seed: 42, epochs: 100, lr: 0.0001 })
    expect(config.optimizers.params).toEqual({ model: "@model", lr: "@lr" })
    expect(config.schedulers.params).toEqual({ train_epochs: "@epochs", max_lr: "@lr" })
    expect(config.loss.type).toBe("mse")
    expect(config.others).toHaveLength(1)
  })

  it("keeps user optimizer values when switching between training and fine-tune", () => {
    const source = parse(initialConfig(components, "Three batteries")) as DefaultConfig
    source.optimizers.params.lr = 0.2

    const config = parse(
      convertConfigShape(stringify(source), components, "Three batteries", {
        shape: "finetune",
        taskType: "BatteryLifeFinetune",
      }),
    ) as DefaultConfig & { task: { type: string } }

    expect(config.task.type).toBe("BatteryLifeFinetune")
    expect(config.optimizers.params).toMatchObject({ model: "@model", lr: 0.2 })
  })

  it("resets the task sections when switching to LPFT and keeps shared values", () => {
    const source = parse(initialConfig(components, "Three batteries")) as DefaultConfig & {
      mate: Record<string, unknown>
    }
    source.mate = { ...source.mate, seed: 7, device: "cuda:0" }
    source.datafactory.params.batch_size = 4
    source.model.params.d_model = 64
    source.optimizers.params.lr = 0.2

    const config = parse(
      convertConfigShape(stringify(source), components, "Three batteries", {
        shape: "lpft",
        taskType: "lpft",
      }),
    ) as Record<string, unknown> & {
      mate: Record<string, unknown>
      task: { type: string; params: Record<string, unknown> }
      optimizers: Array<{ name: string; params: Record<string, unknown> }>
      schedulers: Array<{ name: string }>
      others: Array<{ name: string }>
      datafactory: { params: Record<string, unknown> }
      model: { params: Record<string, unknown> }
    }

    expect(config.task).toEqual({
      type: "lpft",
      params: { lp_epochs: 10, ft_epochs: "@epochs" },
    })
    expect(config.mate).toMatchObject({ seed: 7, device: "cuda:0" })
    expect(config.datafactory.params).toMatchObject({
      dataset: "Three batteries",
      batch_size: 4,
    })
    expect(config.model.params).toMatchObject({ d_model: 64 })
    expect(config.optimizers.map((item) => item.name)).toEqual(["optimizer_LP", "optimizer_FT"])
    expect(config.optimizers[1].params).toMatchObject({ lr: "@lr" })
    expect(config.schedulers.map((item) => item.name)).toEqual(["scheduler_LP", "scheduler_FT"])
    expect(config.others.map((item) => item.name)).toEqual(["early_stop_LP", "early_stop_FT"])
  })

  it("drops LPFT components and a teacher hook when switching away", () => {
    const lpft = initialConfig(components, "Three batteries", { shape: "lpft", taskType: "lpft" })

    const finetune = parse(
      convertConfigShape(lpft, components, "Three batteries", {
        shape: "finetune",
        taskType: "BatteryLifeFinetune",
      }),
    ) as Record<string, unknown> & {
      optimizers: { name: string }
      schedulers: { name: string }
      others: Array<{ name: string }>
      hook?: unknown
      loss: { type: string }
    }
    expect(finetune.optimizers.name).toBe("optimizer")
    expect(finetune.schedulers.name).toBe("scheduler")
    expect(finetune.others.map((item) => item.name)).toEqual(["early_stop"])
    expect(finetune.hook).toBeUndefined()
    expect(finetune.loss).toEqual({ type: "mse" })

    const evaluate = parse(
      convertConfigShape(lpft, components, "Three batteries", {
        shape: "evaluate",
        taskType: "BatteryLifeEvaluate",
      }),
    ) as Record<string, unknown>
    expect(evaluate).not.toHaveProperty("optimizers")
    expect(evaluate).not.toHaveProperty("schedulers")
    expect(evaluate).not.toHaveProperty("loss")
    expect(evaluate).not.toHaveProperty("others")
    expect(evaluate).not.toHaveProperty("hook")
  })

  it("removes a distillation hook and loss when a fine-tune becomes training", () => {
    const source = parse(initialConfig(components, "Three batteries", { shape: "finetune" })) as Record<
      string,
      unknown
    >
    source.hook = [
      {
        type: "teacher_capture",
        name: "teacher_capture",
        params: {
          model: "@model",
          pretrain_path: "@pretrain_path",
          feature_layers: ["inter_MLP"],
        },
      },
    ]
    source.loss = {
      type: "KDRegularization",
      params: { teacher_capture: "@teacher_capture", model: "@model", lambda_kd: 0.1 },
    }

    const config = parse(
      convertConfigShape(stringify(source), components, "Three batteries", {
        shape: "train",
        taskType: "BatteryLifeRun",
      }),
    ) as Record<string, unknown> & { loss: { type: string } }

    expect(config).not.toHaveProperty("hook")
    expect(config.loss).toEqual({ type: "mse" })
  })

  it("sets an explicitly registered task type while keeping the training shape", () => {
    const config = parse(
      convertConfigShape(initialConfig(components, "Three batteries"), components, "Three batteries", {
        shape: "train",
        taskType: "mytask",
      }),
    ) as Record<string, unknown> & { task: { type: string }; optimizers?: unknown }

    expect(config.task.type).toBe("mytask")
    expect(config.optimizers).toBeDefined()
  })
})
