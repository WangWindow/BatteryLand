import { describe, expect, it } from "vitest"
import { parse } from "yaml"
import type { CheckpointBundle, Validation } from "../src/api/types"
import {
  checkpointFile,
  checkpointValidation,
  describeDifference,
  differenceSummary,
  missingScalerRoles,
  setModelFromCheckpoint,
} from "../src/lib/checkpoints"

function bundle(files: CheckpointBundle["files"]): CheckpointBundle {
  return {
    id: "checkpoint-a",
    name: "权重",
    description: "",
    origin: "run",
    source_experiment_id: null,
    created_at: "2026-12-05T10:00:00Z",
    component: null,
    model: { type: "CPMLP", params: { d_model: 64 } },
    files,
    experiments: [],
    weights_sha256: "w",
    size: 10,
  }
}

describe("checkpoint helpers", () => {
  it("replaces the type and params of an existing model section", () => {
    const text = [
      "model:",
      "  type: OldModel",
      "  name: model",
      "  params:",
      "    d_model: 128",
      "    keep: true",
      "",
    ].join("\n")
    const next = parse(setModelFromCheckpoint(text, bundle([]).model)) as {
      model: { type: string; name: string; params: Record<string, unknown> }
    }
    expect(next.model.type).toBe("CPMLP")
    expect(next.model.name).toBe("model")
    expect(next.model.params).toEqual({ d_model: 64 })
  })

  it("adds a model section when the config has none", () => {
    const next = parse(setModelFromCheckpoint("mate:\n  seed: 1\n", bundle([]).model)) as {
      model: { type: string; name: string; params: Record<string, unknown> }
    }
    expect(next.model).toEqual({ type: "CPMLP", name: "model", params: { d_model: 64 } })
  })

  it("reports missing scaler roles and finds files by role", () => {
    const value = bundle([
      { role: "weights", name: "model.safetensors", sha256: "w", size: 10 },
      { role: "label_scaler", name: "label_scaler", sha256: "l", size: 5 },
    ])
    expect(missingScalerRoles(value)).toEqual(["life_class_scaler"])
    expect(checkpointFile(value, "label_scaler")?.name).toBe("label_scaler")
  })

  it("narrows checkpoint validation and formats the first differences", () => {
    const validation = {
      checkpoint: {
        id: "checkpoint-a",
        matches: false,
        missing_scalers: ["life_class_scaler"],
        differences: [
          { name: "d_model", reason: "shape", expected: [128], actual: [64] },
          { name: "bias", reason: "missing" },
          { name: "extra", reason: "unexpected" },
          { name: "dropout", reason: "shape" },
        ],
      },
    } as unknown as Validation
    const detail = checkpointValidation(validation)
    expect(detail?.matches).toBe(false)
    expect(detail?.missing_scalers).toEqual(["life_class_scaler"])
    expect(describeDifference(detail?.differences[0] ?? {})).toBe("d_model 形状不符（期望 [128]，实际 [64]）")
    expect(differenceSummary(detail?.differences ?? [])).toBe(
      "d_model 形状不符（期望 [128]，实际 [64]）、bias 缺失、extra 多余 等",
    )
  })
})
