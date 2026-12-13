import { describe, expect, it } from "vitest"
import type { Validation } from "../src/api/types"
import {
  currentValidation,
  limitationLines,
  limitationTargets,
  validationFingerprint,
} from "../src/lib/validation"

const validation = { valid: true, execution_supported: true } as Validation

function componentValidation(
  limitations: string[],
  details: NonNullable<Validation["limitation_details"]>,
): Validation {
  return {
    valid: false,
    execution_supported: false,
    limitations,
    limitation_details: details,
  } as Validation
}

describe("validation fingerprints", () => {
  it("changes when the config text, split reference, or checkpoint changes", () => {
    const base = validationFingerprint("config", "split:split:1", "checkpoint-a")

    expect(validationFingerprint("config", "split:split:1", "checkpoint-a")).toBe(base)
    expect(validationFingerprint("config changed", "split:split:1", "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "split:other-split:1", "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "federated:fed-a", "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "split:split:1", "checkpoint-b")).not.toBe(base)
    expect(validationFingerprint("config", "split:split:1", "checkpoint-a")).toBe(base)
  })

  it("rejects a stale success response after the edited state changes", () => {
    const current = validationFingerprint("config-v2", "split:split:1")
    const state = { validation, fingerprint: validationFingerprint("config-v1", "split:split:1") }

    expect(currentValidation(state, current)).toBeNull()
    expect(currentValidation(state, state.fingerprint)).toBe(validation)
  })
})

describe("limitation messages", () => {
  it("turns each disabled or deleted component into one named actionable line", () => {
    const result = componentValidation(
      ["component_disabled", "component_deleted"],
      [
        { code: "component_disabled", message: "backend text", scope: "model", type: "CPMLP" },
        { code: "component_deleted", message: "backend text", scope: "metric", type: "mape" },
      ],
    )

    expect(limitationLines(result)).toEqual([
      {
        code: "component_disabled",
        text: "组件 模型 CPMLP 已禁用。",
        componentAction: "启用",
        scope: "model",
      },
      {
        code: "component_deleted",
        text: "组件 评估指标 mape 已删除。",
        componentAction: "恢复",
        scope: "metric",
      },
    ])
  })

  it("falls back to a generic line when the backend omits component details", () => {
    const result = componentValidation(["component_disabled"], [])

    expect(limitationLines(result)).toEqual([
      { code: "component_disabled", text: "配置引用的组件已禁用。", componentAction: "启用" },
    ])
  })

  it("does not repeat a component code that also appears without details", () => {
    const result = componentValidation(
      ["component_disabled", "component_disabled"],
      [{ code: "component_disabled", message: "backend text", scope: "model", type: "CPMLP" }],
    )

    expect(limitationLines(result)).toHaveLength(1)
  })

  it("labels the federated limitations in Chinese", () => {
    const result = {
      ...validation,
      valid: false,
      execution_supported: false,
      limitations: ["federated_settings_missing", "federated_rounds_invalid"],
      limitation_details: [],
    }

    expect(limitationLines(result)).toEqual([
      {
        code: "federated_settings_missing",
        text: "联邦任务需要在 batteryland.federated 里写服务端房间设置。",
      },
      { code: "federated_rounds_invalid", text: "联邦轮数必须是正整数。" },
    ])
  })

  it("keeps the redesigned federated limitation texts", () => {
    const result = {
      ...validation,
      valid: false,
      execution_supported: false,
      limitations: [
        "federated_unsupported",
        "federated_settings_unexpected",
        "federated_parameters_invalid",
        "federated_strategy_unknown",
        "federated_strategy_parameters_invalid",
        "federated_local_epochs_invalid",
        "federated_expected_clients_invalid",
        "federated_split_not_allowed",
      ],
      limitation_details: [],
    }

    expect(limitationLines(result).map((line) => line.text)).toEqual([
      "当前训练插件不支持联邦训练。",
      "batteryland.federated 只能用于联邦训练任务。",
      "服务端房间设置不完整或有未知字段；联邦任务的 task 不需要参数。",
      "所选聚合策略不可用。",
      "聚合策略的参数不正确。",
      "每轮本地训练轮数必须是正整数。",
      "需要加入的客户端数量必须是大于 1 的整数。",
      "联邦实验不选择数据集；每个客户端加入时自己选择数据集。",
    ])
  })

  it("keeps other server limitations in the same list", () => {
    const result = {
      valid: false,
      execution_supported: false,
      limitations: ["checkpoint_required", "component_disabled"],
      limitation_details: [
        { code: "component_disabled", message: "backend text", scope: "loss", type: "mse" },
      ],
    } as Validation

    expect(limitationLines(result)).toEqual([
      {
        code: "component_disabled",
        text: "组件 损失函数 mse 已禁用。",
        componentAction: "启用",
        scope: "loss",
      },
      { code: "checkpoint_required", text: "请选择源模型（权重）。" },
    ])
  })
})

describe("limitation targets", () => {
  it("maps each known limitation to the editor control it concerns", () => {
    expect(limitationTargets(["federated_rounds_invalid"])).toEqual(["rounds"])
    expect(limitationTargets(["federated_local_epochs_invalid"])).toEqual(["localEpochs"])
    expect(limitationTargets(["federated_expected_clients_invalid"])).toEqual(["expectedClients"])
    expect(limitationTargets(["checkpoint_required", "checkpoint_model_mismatch"])).toEqual(["checkpoint"])
    expect(limitationTargets(["federated_strategy_unknown"])).toEqual(["strategy"])
    expect(limitationTargets(["federated_strategy_parameters_invalid"])).toEqual(["strategyParams"])
    expect(limitationTargets(["federated_settings_missing", "federated_parameters_invalid"])).toEqual([
      "federated",
    ])
    expect(limitationTargets(["federated_split_not_allowed"])).toEqual(["split"])
    expect(limitationTargets(["empty_training_partition"])).toEqual(["dataset"])
  })

  it("keeps the first mention order and deduplicates", () => {
    expect(
      limitationTargets([
        "checkpoint_required",
        "federated_rounds_invalid",
        "checkpoint_missing",
        "federated_rounds_invalid",
      ]),
    ).toEqual(["checkpoint", "rounds"])
  })

  it("ignores codes the editor cannot point at", () => {
    expect(limitationTargets(["component_disabled", "made_up_code"])).toEqual([])
  })
})
