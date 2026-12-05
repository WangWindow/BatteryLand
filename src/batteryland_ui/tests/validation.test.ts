import { describe, expect, it } from "vitest"
import type { Validation } from "../src/api/types"
import {
  currentValidation,
  limitationLines,
  limitationText,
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
  it("changes when the config text, split, split version, or checkpoint changes", () => {
    const base = validationFingerprint("config", "split", 1, "checkpoint-a")

    expect(validationFingerprint("config", "split", 1, "checkpoint-a")).toBe(base)
    expect(validationFingerprint("config changed", "split", 1, "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "other-split", 1, "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "split", 1, "checkpoint-b")).not.toBe(base)
    expect(validationFingerprint("config", "split", 1, "checkpoint-a")).toBe(base)
  })

  it("rejects a stale success response after the edited state changes", () => {
    const current = validationFingerprint("config-v2", "split", 1)
    const state = { validation, fingerprint: validationFingerprint("config-v1", "split", 1) }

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
      { code: "component_disabled", text: "组件 模型 CPMLP 已禁用。", componentAction: "启用" },
      { code: "component_deleted", text: "组件 评估指标 mape 已删除。", componentAction: "恢复" },
    ])
    expect(limitationText(result)).toBe("组件 模型 CPMLP 已禁用。；组件 评估指标 mape 已删除。")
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
      { code: "component_disabled", text: "组件 损失函数 mse 已禁用。", componentAction: "启用" },
      { code: "checkpoint_required", text: "请选择源模型（权重）。" },
    ])
  })
})
