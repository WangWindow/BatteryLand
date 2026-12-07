import { describe, expect, it } from "vitest"
import type { TrainingTask } from "../src/api/types"
import {
  fallbackTasks,
  taskCapability,
  taskEvaluationOnly,
  taskLabel,
  taskOptions,
  taskRegistered,
  taskRequiresCheckpoint,
  taskShape,
  taskToken,
} from "../src/lib/task-support"

function task(patch: Partial<TrainingTask> & Pick<TrainingTask, "type" | "kind">): TrainingTask {
  return {
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    ...patch,
  }
}

const registered: TrainingTask[] = [
  task({ type: "batterylifeevaluate", kind: "evaluate", requires_checkpoint: true, evaluation_only: true }),
  task({ type: "batterylifefinetune", kind: "finetune", requires_checkpoint: true }),
  task({ type: "batteryliferun", kind: "train" }),
  task({ type: "lpft", kind: "finetune", requires_checkpoint: true }),
  task({ type: "mytask", kind: "train" }),
]

describe("training task catalog", () => {
  it("labels the known tasks and leaves other registered names raw", () => {
    expect(taskLabel("batteryliferun")).toBe("训练")
    expect(taskLabel("BatteryLifeFinetune")).toBe("微调")
    expect(taskLabel("batterylifeevaluate")).toBe("评估")
    expect(taskLabel("lpft")).toBe("LPFT 微调")
    expect(taskLabel("SomeFutureTask")).toBe("SomeFutureTask")
  })

  it("keeps a stable selector order from the endpoint list", () => {
    const options = taskOptions(registered, "batteryliferun")

    expect(options.map((option) => option.token)).toEqual([
      "run",
      "finetune",
      "lpft",
      "evaluate",
      "task:mytask",
    ])
    expect(options.map((option) => option.label)).toEqual(["训练", "微调", "LPFT 微调", "评估", "mytask"])
  })

  it("takes checkpoint and evaluation rules from each descriptor", () => {
    expect(taskRequiresCheckpoint("lpft", registered)).toBe(true)
    expect(taskRequiresCheckpoint("BatteryLifeRun", registered)).toBe(false)
    expect(taskEvaluationOnly("batterylifeevaluate", registered)).toBe(true)
    expect(taskEvaluationOnly("lpft", registered)).toBe(false)
    expect(taskShape("lpft", registered)).toBe("lpft")
    expect(taskShape("BatteryLifeEvaluate", registered)).toBe("evaluate")
    expect(taskShape("mytask", registered)).toBe("train")
    expect(taskRegistered("lpft", registered)).toBe(true)
    expect(taskRegistered("unknown", registered)).toBe(false)
  })

  it("falls back to the three standard tasks with their checkpoint rule", () => {
    expect(fallbackTasks.map((item) => taskToken(item.type))).toEqual(["run", "finetune", "evaluate"])
    expect(taskRequiresCheckpoint("BatteryLifeFinetune", undefined)).toBe(true)
    expect(taskRequiresCheckpoint("BatteryLifeEvaluate", undefined)).toBe(true)
    expect(taskRequiresCheckpoint("BatteryLifeRun", undefined)).toBe(false)
    expect(taskShape("BatteryLifeFinetune", undefined)).toBe("finetune")
    expect(taskOptions(undefined, "BatteryLifeRun").map((option) => option.label)).toEqual([
      "训练",
      "微调",
      "评估",
    ])
  })

  it("keeps an unknown current config selectable", () => {
    const options = taskOptions(registered, "LegacyTask")

    expect(options.at(-1)).toMatchObject({
      token: "task:LegacyTask",
      label: "LegacyTask",
      type: "LegacyTask",
    })
  })
})

describe("task capability copy", () => {
  it("asks for a checkpoint before a checkpoint task can run", () => {
    expect(taskCapability("lpft", { registered: true, requiresCheckpoint: true })).toMatchObject({
      label: "LPFT 微调",
      badge: "需选择权重",
      summary: "选择权重后才能运行。",
    })
    expect(
      taskCapability("lpft", {
        registered: true,
        requiresCheckpoint: true,
        checkpointSelected: true,
      }),
    ).toMatchObject({ badge: "可运行" })
  })

  it("keeps the standard training copy and marks other registered tasks", () => {
    // The success summary is null on purpose: the page description already says
    // the draft is saved here and the run is submitted on the detail page.
    expect(taskCapability("batteryliferun", { registered: true })).toMatchObject({
      label: "训练",
      badge: "可运行",
      summary: null,
    })
    expect(taskCapability("mytask", { registered: true })).toMatchObject({
      label: "mytask",
      badge: "已注册",
    })
    expect(taskCapability("mytask", {})).toMatchObject({ badge: "待校验" })
  })
})
