import { expect, test } from "@playwright/test"

// Deep links must offer an explicit way back: opening a detail page by URL
// shows the back link to its list, and following it lands on that list.
const timestamp = "2026-12-05T10:00:00Z"
const experimentId = "77777777-7777-4777-8777-777777777777"
const runId = "run-42"

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, message: "ok", data }),
  }
}

const experiment = {
  id: experimentId,
  name: "回链测试实验",
  kind: "train",
  state: "succeeded",
  revision: 1,
  version: 1,
  created_at: timestamp,
  requested_device: "auto",
  effective_device: "cuda:0",
  actual_device: "cuda:0",
  actual_gpu_uuid: null,
  execution: null,
  collection: { status: "ready", error: null },
  experiment_id: experimentId,
  config_text: "mate:\n  device: auto\n",
  split_text: '{"dataset":"demo","train":[],"val":[],"test":[]}',
  split_id: null,
  split_version: null,
  config_sha256: "config-hash",
  split_sha256: "split-hash",
  config: {},
  split: {},
  split_counts: { train: 0, val: 0, test: 0 },
  receipt: { execution_supported: true },
  provider_commit: "provider-commit",
}

const run = {
  id: runId,
  kind: "battery_index",
  title: "回链测试分析索引",
  state: "succeeded",
  progress_done: 2,
  progress_total: 2,
  progress_unit: "块电池",
  params: {},
  summary: null,
  error: null,
  scheduler_job_id: null,
  created_at: timestamp,
  started_at: timestamp,
  finished_at: timestamp,
  archived_at: null,
  result: null,
}

test("an experiment deep link offers the way back to the list", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/validated-experiments") {
      return route.fulfill(envelope({ items: [experiment], total: 1, page: 1, page_size: 30 }))
    }
    if (path === `/validated-experiments/${experimentId}`) return route.fulfill(envelope(experiment))
    if (path === `/validated-experiments/${experimentId}/status`) {
      return route.fulfill(
        envelope({
          id: experimentId,
          state: "succeeded",
          revision: 1,
          resolved_device: null,
          actual_device: null,
          actual_gpu_uuid: null,
        }),
      )
    }
    if (path === `/experiments/${experimentId}/results`) {
      return route.fulfill(
        envelope({ available: false, version: 0, metrics: [], predictions: [], warnings: [] }),
      )
    }
    if (path === `/experiments/${experimentId}/artifacts`) return route.fulfill(envelope([]))
    return route.fulfill(envelope({ items: [], total: 0, page: 1, page_size: 50 }))
  })

  await page.goto(`/experiments/${experimentId}`)
  await expect(page.getByRole("heading", { level: 1, name: "回链测试实验" })).toBeVisible()

  const back = page.getByRole("link", { name: "返回实验列表" })
  await expect(back).toBeVisible()
  await expect(back).toHaveAttribute("href", "/experiments")
  await back.click()
  await expect(page).toHaveURL("/experiments")
  await expect(page.getByRole("heading", { level: 1, name: "实验" })).toBeVisible()
})

test("an analysis-run deep link offers the way back to the list", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/analysis-runs/meta") return route.fulfill(envelope({ kinds: [], states: [] }))
    if (path === "/analysis-runs") {
      return route.fulfill(envelope({ items: [run], total: 1, page: 1, page_size: 50 }))
    }
    if (path === `/analysis-runs/${runId}`) return route.fulfill(envelope(run))
    return route.fulfill(envelope({ items: [], total: 0, page: 1, page_size: 50 }))
  })

  await page.goto(`/analysis/runs/${runId}`)
  await expect(page.getByRole("heading", { level: 1, name: "回链测试分析索引" })).toBeVisible()

  const back = page.getByRole("link", { name: "返回分析记录" })
  await expect(back).toBeVisible()
  await expect(back).toHaveAttribute("href", "/analysis/runs")
  await back.click()
  await expect(page).toHaveURL("/analysis/runs")
  await expect(page.getByRole("heading", { level: 1, name: "分析记录" })).toBeVisible()
})
