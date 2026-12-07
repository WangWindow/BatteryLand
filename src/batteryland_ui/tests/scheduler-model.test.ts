import { describe, expect, it } from "vitest"
import type { Job } from "../src/api/types"
import { jobRank, pauseReason, resumeReason } from "../src/features/scheduler/model"

function job(overrides: Partial<Job>): Job {
  return {
    id: "job-1",
    kind: "train",
    name: "训练任务",
    state: "queued",
    force: false,
    requested_device: null,
    assigned_device: null,
    created_at: "2026-10-25T10:00:00Z",
    started_at: null,
    finished_at: null,
    progress: null,
    error: null,
    experiment_id: null,
    ...overrides,
  }
}

describe("scheduler model helpers", () => {
  it("ranks queued jobs before active and finished ones and explains disabled actions", () => {
    expect(jobRank(job({ state: "queued" }))).toBe(0)
    expect(jobRank(job({ state: "paused" }))).toBe(1)
    expect(jobRank(job({ state: "succeeded" }))).toBe(2)
    expect(pauseReason("queued")).toContain("尚未开始")
    expect(resumeReason("running")).toContain("无需继续")
  })
})
