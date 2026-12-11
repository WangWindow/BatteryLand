import { expect, type Page, test } from "@playwright/test"
import { envelope } from "./fixtures"

const experimentId = "77777777-7777-4777-8777-777777777777"
const timestamp = "2026-12-05T10:00:00Z"

function experiment() {
  return {
    id: experimentId,
    name: "日志面板测试",
    kind: "train",
    state: "succeeded",
    revision: 1,
    created_at: timestamp,
    requested_device: "auto",
    effective_device: "cpu",
    actual_device: "cpu",
    actual_gpu_uuid: null,
    execution: null,
    collection: { status: "ready", error: null },
    version: 1,
    experiment_id: experimentId,
    config_text: "mate:\n  device: auto\n",
    split_text: "{}",
    split_id: null,
    split_version: null,
    config_sha256: "config-hash",
    split_sha256: "split-hash",
    config: {},
    split: {},
    split_counts: { train: 0, val: 0, test: 0 },
    receipt: { execution_supported: true },
    provider_commit: "provider-commit",
    checkpoint_id: null,
    federated_split_id: null,
  }
}

async function mockExperimentRoutes(page: Page, logForStream: (stream: string) => string) {
  const logRequests: URL[] = []
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === `/validated-experiments/${experimentId}`) {
      return route.fulfill(envelope(experiment()))
    }
    if (request.method() === "GET" && path === `/experiments/${experimentId}/logs`) {
      logRequests.push(url)
      const stream = url.searchParams.get("stream") ?? ""
      return route.fulfill(
        envelope({
          stream,
          text: logForStream(stream),
          next_cursor: "cursor",
          eof: true,
          state: "succeeded",
        }),
      )
    }
    if (request.method() === "GET" && path === `/experiments/${experimentId}/artifacts`) {
      return route.fulfill(envelope([]))
    }
    if (request.method() === "GET" && path === `/experiments/${experimentId}/results`) {
      return route.fulfill(
        envelope({
          available: false,
          version: null,
          reason: "暂无结果",
          metrics: [],
          predictions: [],
          warnings: [],
        }),
      )
    }
    return route.fulfill(envelope({ detail: `Unmocked ${request.method()} ${path}` }, 404))
  })
  return logRequests
}

test("shows one console log view without a duplicate stream toggle", async ({ page }) => {
  await mockExperimentRoutes(page, (stream) => (stream === "console" ? "完整控制台输出" : "重复训练输出"))

  await page.goto(`/experiments/${experimentId}`)

  await expect(page.locator("pre")).toContainText("完整控制台输出")
  await expect(page.getByRole("button", { name: "控制台" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "训练输出" })).toHaveCount(0)
})

test("uses train logs when the console stream is empty", async ({ page }) => {
  const requests = await mockExperimentRoutes(page, (stream) => (stream === "train" ? "旧实验训练日志" : ""))

  await page.goto(`/experiments/${experimentId}`)

  await expect(page.locator("pre")).toContainText("旧实验训练日志")
  expect(requests.map((url) => url.searchParams.get("stream"))).toContain("console")
  expect(requests.map((url) => url.searchParams.get("stream"))).toContain("train")
  const trainRequest = requests.find((url) => url.searchParams.get("stream") === "train")
  expect(trainRequest?.searchParams.has("cursor")).toBe(false)
})
