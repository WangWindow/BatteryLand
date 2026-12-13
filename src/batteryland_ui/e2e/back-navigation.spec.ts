import { expect, test } from "@playwright/test"
import { envelope } from "./fixtures"

// Deep links must offer an explicit way back: opening a detail page by URL
// shows the back link to its list, and following it lands on that list.
const timestamp = "2026-12-05T10:00:00Z"
const experimentId = "77777777-7777-4777-8777-777777777777"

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
