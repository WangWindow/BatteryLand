import { describe, expect, it } from "vitest"
import { parse, stringify } from "yaml"
import type { Component } from "../src/api/types"
import { applyFineTuneVariant, fineTuneVariant } from "../src/lib/fine-tune"
import { initialConfig } from "../src/lib/initial-config"

const types: Array<[string, string]> = [
  ["runtime", "accelerator"],
  ["datafactory", "batterylandbatterylifedatasetfactory"],
  ["model", "cpmlp"],
  ["optimizers", "adambuilder"],
  ["schedulers", "onecyclelrbuilder"],
  ["loss", "mse"],
  ["loss", "kdregularization"],
  ["loss", "l2sp"],
  ["hook", "teacher_capture"],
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

function fineTune(extra?: (value: Record<string, unknown>) => void): string {
  const value = parse(initialConfig(components, "Three batteries", { shape: "finetune" })) as Record<
    string,
    unknown
  >
  extra?.(value)
  return stringify(value)
}

type Config = {
  mate: Record<string, unknown>
  hook?: Array<{ type: string; name?: string; params: Record<string, unknown> }>
  loss: { type: string; params?: Record<string, unknown> }
  optimizers: { params: Record<string, unknown> }
}

describe("fine-tune presets", () => {
  it("adds the distillation teacher hook and loss", () => {
    const text = fineTune((value) => {
      value.mate = { ...(value.mate as Record<string, unknown>), seed: 7, device: "cuda:0" }
      value.optimizers = {
        type: "adambuilder",
        name: "optimizer",
        params: { model: "@model", lr: 0.2 },
      }
    })

    const config = parse(applyFineTuneVariant(text, "knowledge", components)) as Config

    expect(config.mate).toMatchObject({ seed: 7, device: "cuda:0" })
    expect(config.optimizers.params).toMatchObject({ lr: 0.2 })
    expect(config.hook).toEqual([
      {
        type: "teacher_capture",
        name: "teacher_capture",
        params: {
          model: "@model",
          pretrain_path: "@pretrain_path",
          feature_layers: ["inter_MLP"],
        },
      },
    ])
    expect(config.loss).toEqual({
      type: "kdregularization",
      params: {
        teacher_capture: "@teacher_capture",
        model: "@model",
        lambda_kd: 0.1,
      },
    })
    expect(fineTuneVariant(config)).toBe("knowledge")
  })

  it("replaces distillation with L2SP and removes the teacher hook", () => {
    const distilled = applyFineTuneVariant(fineTune(), "knowledge", components)
    const config = parse(applyFineTuneVariant(distilled, "l2sp", components)) as Config

    expect(config.hook).toBeUndefined()
    expect(config.loss).toEqual({
      type: "l2sp",
      params: { model: "@model", pretrain_path: "@pretrain_path", lambda_sp: 0.1 },
    })
    expect(fineTuneVariant(config)).toBe("l2sp")
  })

  it("returns to the standard loss and removes only the teacher hook", () => {
    const distilled = fineTune((value) => {
      value.hook = [
        { type: "print_batch_log", params: { interval: 100 } },
        {
          type: "teacher_capture",
          name: "teacher_capture",
          params: { model: "@model", pretrain_path: "@pretrain_path", feature_layers: ["inter_MLP"] },
        },
      ]
    })
    const config = parse(
      applyFineTuneVariant(applyFineTuneVariant(distilled, "knowledge", components), "standard", components),
    ) as Config

    expect(config.hook).toEqual([{ type: "print_batch_log", params: { interval: 100 } }])
    expect(config.loss).toEqual({ type: "mse" })
    expect(fineTuneVariant(config)).toBe("standard")
  })

  it("leaves invalid YAML untouched", () => {
    expect(applyFineTuneVariant("task: [", "knowledge", components)).toBe("task: [")
  })
})
