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
    error: null,
    experiment_id: patch.kind === "train" ? patch.id : null,
    ...patch,
  }
}

function mockBackend(jobs: Job[]) {
  return async (page: import("@playwright/test").Page) => {
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname.replace("/api/v1", "")
      const success = (data: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify({ code: 0, message: "ok", data }),
        })
      if (request.method() === "GET" && path === "/scheduler/jobs") return success(jobs)
      if (request.method() === "GET" && path === "/scheduler/resources") return success([])
      if (request.method() === "GET" && path === "/scheduler/status") {
        return success({ enabled: true, node_id: "node-1", last_action: null, reason: null })
      }
      if (request.method() === "POST" && path === "/scheduler/jobs/clear") {
        const body = JSON.parse(request.postData() ?? "{}") as { category?: string }
        clearCalls.push(body)
        const remove =
          body.category === "finished"
            ? ["succeeded"]
            : ["failed", "needs_reconciliation", "stopped", "cancelled"]
        const swept = jobs.filter((item) => remove.includes(item.state))
        jobs = jobs.filter((item) => !remove.includes(item.state))
        return success({
          category: body.category,
          train: swept.filter((item) => item.kind === "train").length,
          analysis_index: swept.filter((item) => item.kind === "analysis_index").length,
          total: swept.length,
        })
      }
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
      })
    })
  }
}

let clearCalls: unknown[] = []

test.beforeEach(() => {
  clearCalls = []
})

test("queue counts show and clearing finished removes only those jobs", async ({ page }) => {
  await mockBackend([
    job({ id: "train-running", kind: "train", name: "训练运行", state: "running" }),
    job({
      id: "train-done",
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
      created_at: "2026-12-05T07:00:00Z",
      finished_at: "2026-12-05T07:10:00Z",
      error: "分析进程退出（exit 1）",
    }),
  ])(page)

  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "调度与资源" })).toBeVisible()
  await expect(page.getByText("可清理：已完成 1 · 异常 1")).toBeVisible()
  await expect(page.locator("tbody tr")).toHaveCount(3)
  await expect(page.getByRole("button", { name: "清理已完成" })).toBeEnabled()
  await expect(page.getByRole("button", { name: "清理异常" })).toBeEnabled()

  await page.getByRole("button", { name: "清理已完成" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("1 个已完成的任务")
  await expect(dialog).toContainText("运行中和等待中的任务不受影响")
  expect(clearCalls).toHaveLength(0)

  await dialog.getByRole("button", { name: "清理任务" }).click()
  await expect(page.getByRole("status")).toContainText("已清理 1 个任务：训练 1 个，分析索引 0 个")
  expect(clearCalls).toEqual([{ category: "finished" }])

  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("训练运行")
  await expect(page.getByText("训练完成")).toHaveCount(0)
  await expect(page.getByText("索引失败")).toBeVisible()
  await expect(page.getByRole("button", { name: "清理已完成" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "清理异常" })).toBeEnabled()
})

test("clearing abnormal posts the abnormal category and keeps running jobs", async ({ page }) => {
  await mockBackend([
    job({ id: "train-running", kind: "train", name: "训练运行", state: "running" }),
    job({
      id: "train-stopped",
      kind: "train",
      name: "训练已停止",
      state: "stopped",
      created_at: "2026-12-05T08:00:00Z",
      finished_at: "2026-12-05T08:20:00Z",
    }),
    job({
      id: "index-cancelled",
      kind: "analysis_index",
      name: "索引已取消",
      state: "cancelled",
      created_at: "2026-12-05T07:30:00Z",
      finished_at: "2026-12-05T07:40:00Z",
    }),
  ])(page)

  await page.goto("/scheduler")
  await expect(page.getByText("异常 2")).toBeVisible()
  await page.getByRole("button", { name: "清理异常" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("2 个异常任务")
  await dialog.getByRole("button", { name: "清理任务" }).click()
  await expect(page.getByRole("status")).toContainText("已清理 2 个任务：训练 1 个，分析索引 1 个")
  expect(clearCalls).toEqual([{ category: "abnormal" }])

  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("训练运行")
  await expect(page.getByRole("button", { name: "清理已完成" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "清理异常" })).toBeDisabled()
})
