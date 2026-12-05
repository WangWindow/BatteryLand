import { expect, test } from "@playwright/test"

const now = "2026-12-05T10:00:00Z"

type Job = {
  id: string
  kind: "train" | "analysis_index"
  name: string
  state: string
  requested_device: string | null
  assigned_device: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  progress: {
    analyzed: number
    failed: number
    pending: number
    total: number
    job_total?: number
    job_done?: number
  } | null
  error: string | null
  experiment_id: string | null
}

function job(patch: Partial<Job> & Pick<Job, "id" | "kind" | "name" | "state">): Job {
  return {
    requested_device: "auto",
    assigned_device: patch.state === "queued" ? null : "cuda:0",
    created_at: now,
    started_at: patch.state === "queued" ? null : "2026-12-05T10:00:02Z",
    finished_at: null,
    progress: null,
    error: null,
    experiment_id: patch.kind === "train" ? patch.id : null,
    ...patch,
  }
}

test("shows both job kinds, GPU slots and the three analysis index actions", async ({ page }) => {
  const progress = { analyzed: 420, failed: 3, pending: 1297, total: 1720, job_total: 1720, job_done: 120 }
  let jobs: Job[] = [
    job({
      id: "train-queued",
      kind: "train",
      name: "训练排队",
      state: "queued",
      created_at: "2026-12-05T09:00:00Z",
    }),
    job({
      id: "index-queued",
      kind: "analysis_index",
      name: "索引排队",
      state: "queued",
      created_at: "2026-12-05T09:20:00Z",
      progress: { analyzed: 0, failed: 0, pending: 1720, total: 1720 },
    }),
    job({
      id: "train-running",
      kind: "train",
      name: "训练运行",
      state: "running",
      created_at: "2026-12-05T09:10:00Z",
      assigned_device: "cuda:0",
    }),
    job({
      id: "index-running",
      kind: "analysis_index",
      name: "索引运行",
      state: "running",
      created_at: "2026-12-05T09:30:00Z",
      assigned_device: "cpu",
      progress,
    }),
    job({
      id: "train-finished",
      kind: "train",
      name: "训练完成",
      state: "succeeded",
      created_at: "2026-12-05T08:00:00Z",
      finished_at: "2026-12-05T08:20:00Z",
    }),
    job({
      id: "index-failed",
      kind: "analysis_index",
      name: "索引失败",
      state: "failed",
      created_at: "2026-12-05T07:40:00Z",
      started_at: "2026-12-05T07:40:02Z",
      finished_at: "2026-12-05T07:50:00Z",
      progress: { analyzed: 300, failed: 1, pending: 1419, total: 1720 },
      error: "分析进程退出（exit 1）",
    }),
  ]
  let cancelCalls = 0
  let stopCalls = 0

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const success = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data }),
      })

    if (request.method() === "GET" && path === "/scheduler/jobs") {
      return success(jobs)
    }
    if (request.method() === "GET" && path === "/scheduler/resources") {
      return success([
        {
          id: "node-abcdef123456",
          last_seen_at: now,
          resources: {
            cpu_percent: 23.4,
            memory_total: 32 * 1024 ** 3,
            memory_available: 20 * 1024 ** 3,
            gpus: [
              {
                cuda_index: 0,
                uuid: "GPU-A",
                total_bytes: 24 * 1024 ** 3,
                free_bytes: 16 * 1024 ** 3,
                memory_used_bytes: 8 * 1024 ** 3,
                utilization_percent: 45,
                slots_total: 4,
                slots_used: 2,
              },
              {
                cuda_index: 1,
                uuid: "GPU-B",
                total_bytes: 24 * 1024 ** 3,
                free_bytes: 24 * 1024 ** 3,
                memory_used_bytes: 0,
                utilization_percent: 0,
                slots_total: 4,
                slots_used: 0,
              },
            ],
          },
        },
      ])
    }
    if (request.method() === "GET" && path === "/scheduler/status") {
      return success({
        enabled: true,
        node_id: "node-abcdef123456",
        last_action: null,
        reason: null,
      })
    }
    const action = path.match(/^\/jobs\/analysis-index\/([^/]+)\/(pause|resume|cancel)$/)
    if (request.method() === "POST" && action) {
      const id = action[1]
      const nextState = action[2] === "pause" ? "paused" : action[2] === "resume" ? "queued" : "cancelled"
      if (action[2] === "cancel") cancelCalls += 1
      jobs = jobs.map((item) => (item.id === id ? { ...item, state: nextState } : item))
      return success(jobs.find((item) => item.id === id))
    }
    if (request.method() === "POST" && path === "/validated-experiments/train-running/stop") {
      stopCalls += 1
      jobs = jobs.map((item) => (item.id === "train-running" ? { ...item, state: "stopped" } : item))
      return success({})
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
    })
  })

  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "任务与资源" })).toBeVisible()
  await expect(page.getByText("每 5 秒自动更新")).toBeVisible()

  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(6)
  await expect(rows.nth(0)).toContainText("训练排队")
  await expect(rows.nth(1)).toContainText("索引排队")
  await expect(rows.nth(2)).toContainText("训练运行")
  await expect(rows.nth(3)).toContainText("索引运行")
  await expect(rows.nth(4)).toContainText("训练完成")
  await expect(rows.nth(5)).toContainText("索引失败")
  await expect(page.getByRole("link", { name: "训练运行" })).toHaveAttribute(
    "href",
    "/experiments/train-running",
  )
  await expect(rows.nth(3)).toContainText("420 / 1,720")
  await expect(rows.nth(3)).toContainText("本次 120 / 1,720")
  await expect(rows.nth(3)).toContainText("7%")
  await expect(rows.nth(3)).toContainText("索引运行")
  await expect(rows.nth(5)).toContainText("分析进程退出（exit 1）")

  const gpuA = page.getByTitle("GPU-A")
  await expect(gpuA).toContainText("槽位 2 / 4")
  await expect(gpuA).toContainText("显存 8.0 GB / 24.0 GB")
  await expect(gpuA).toContainText("空闲显存 16.0 GB")
  await expect(page.getByText(/GPU 槽位 2 \/ 8/).first()).toBeVisible()

  const queuedIndex = rows.filter({ hasText: "索引排队" })
  await expect(queuedIndex.getByRole("button", { name: "暂停 索引排队" })).toBeDisabled()
  await expect(queuedIndex.getByRole("button", { name: "继续 索引排队" })).toBeDisabled()
  await expect(queuedIndex.getByRole("button", { name: "取消 索引排队" })).toBeEnabled()
  await expect(queuedIndex.getByRole("button", { name: "暂停 索引排队" })).toHaveAttribute(
    "title",
    /尚未开始/,
  )

  const runningIndex = rows.filter({ hasText: "索引运行" })
  await expect(runningIndex.getByRole("button", { name: "暂停 索引运行" })).toBeEnabled()
  await expect(runningIndex.getByRole("button", { name: "继续 索引运行" })).toBeDisabled()
  await expect(runningIndex.getByRole("button", { name: "取消 索引运行" })).toBeEnabled()

  await runningIndex.getByRole("button", { name: "暂停 索引运行" }).click()
  await expect(runningIndex).toContainText("已暂停")
  await expect(runningIndex.getByRole("button", { name: "继续 索引运行" })).toBeEnabled()
  await expect(runningIndex.getByRole("button", { name: "暂停 索引运行" })).toBeDisabled()

  await runningIndex.getByRole("button", { name: "继续 索引运行" }).click()
  await expect(runningIndex).toContainText("排队中")
  await expect(runningIndex.getByRole("button", { name: "暂停 索引运行" })).toBeDisabled()
  await expect(runningIndex.getByRole("button", { name: "继续 索引运行" })).toBeDisabled()
  await expect(runningIndex.getByRole("button", { name: "取消 索引运行" })).toBeEnabled()

  await runningIndex.getByRole("button", { name: "取消 索引运行" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("取消会清空尚未开始的分析任务")
  expect(cancelCalls).toBe(0)
  await dialog.getByRole("button", { name: "取消任务" }).click()
  await expect(runningIndex).toContainText("已取消")
  await expect(runningIndex.getByRole("button", { name: /取消/ })).toHaveCount(0)
  expect(cancelCalls).toBe(1)

  const runningTrain = rows.filter({ hasText: "训练运行" })
  await runningTrain.getByRole("button", { name: "终止实验" }).click()
  const stopDialog = page.getByRole("dialog")
  await expect(stopDialog).toContainText("正在运行的训练会停止")
  expect(stopCalls).toBe(0)
  await stopDialog.getByRole("button", { name: "终止实验" }).click()
  await expect(runningTrain).toContainText("已停止")
  expect(stopCalls).toBe(1)
})
