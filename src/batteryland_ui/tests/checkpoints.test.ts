import { describe, expect, it } from "vitest"
import type { CheckpointBundle, Validation } from "../src/api/types"
import {
  checkpointFile,
  checkpointValidation,
  describeDifference,
  differenceSummary,
  missingScalerRoles,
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
