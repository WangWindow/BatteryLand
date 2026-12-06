import { describe, expect, it } from "vitest"
import { queueCounts } from "../src/lib/queue"

describe("queueCounts", () => {
  it("groups jobs into running, waiting, finished and abnormal", () => {
    expect(
      queueCounts([
        { state: "queued" },
        { state: "running" },
        { state: "starting" },
        { state: "pausing" },
        { state: "paused" },
        { state: "succeeded" },
        { state: "failed" },
        { state: "stopped" },
        { state: "cancelled" },
        { state: "needs_reconciliation" },
      ]),
    ).toEqual({ running: 4, waiting: 1, finished: 1, abnormal: 4 })
  })

  it("returns zeros for an empty queue and ignores unknown states", () => {
    expect(queueCounts([])).toEqual({ running: 0, waiting: 0, finished: 0, abnormal: 0 })
    expect(queueCounts([{ state: "mystery" }])).toEqual({
      running: 0,
      waiting: 0,
      finished: 0,
      abnormal: 0,
    })
  })
})
