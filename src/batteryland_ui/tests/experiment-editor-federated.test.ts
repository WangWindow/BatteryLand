import { describe, expect, it } from "vitest"
import type { TrainingTask } from "../src/api/types"
import { isFederatedEditor } from "../src/features/experiment-editor/schema-model"

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
] as TrainingTask[]

describe("editor federated context", () => {
  it("follows the document task type", () => {
    expect(
      isFederatedEditor(tasks, {
        taskType: "BatteryLifeFederated",
        taskParam: "",
        documentReady: true,
      }),
    ).toBe(true)
    expect(
      isFederatedEditor(tasks, {
        taskType: "batterylifefederated",
        taskParam: "",
        documentReady: true,
      }),
    ).toBe(true)
    expect(
      isFederatedEditor(tasks, {
        taskType: "BatteryLifeRun",
        taskParam: "federated",
        documentReady: true,
      }),
    ).toBe(false)
  })

  it("uses the deep link only before the document is ready", () => {
    expect(
      isFederatedEditor(tasks, {
        taskType: "",
        taskParam: "federated",
        documentReady: false,
      }),
    ).toBe(true)
    expect(
      isFederatedEditor(tasks, {
        taskType: "",
        taskParam: "federated",
        documentReady: true,
      }),
    ).toBe(false)
    expect(
      isFederatedEditor(tasks, {
        taskType: "",
        taskParam: "run",
        documentReady: false,
      }),
    ).toBe(false)
  })

  it("does not treat an unknown task as federated", () => {
    expect(
      isFederatedEditor(tasks, {
        taskType: "UnknownTask",
        taskParam: "",
        documentReady: true,
      }),
    ).toBe(false)
  })
})
