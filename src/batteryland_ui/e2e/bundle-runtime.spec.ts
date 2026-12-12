import { expect, type Page, test } from "@playwright/test"
import { envelope } from "./fixtures"

const sampleBundleId = "batteryland.sample-page"
const samplePath = "/bundle-samples/hot"
const sampleModuleUrl = `/api/v1/bundles/${sampleBundleId}/assets/ui/page.js?version=1.0.0`
const sampleStyleUrl = `/api/v1/bundles/${sampleBundleId}/assets/ui/page.css?version=1.0.0`

const sampleBundle = {
  id: sampleBundleId,
  version: "1.0.0",
  mode: "module",
  activation: "hot",
  pages: [
    {
      path: samplePath,
      title: "热加载样例",
      icon: "Puzzle",
      url: sampleModuleUrl,
      styles: [sampleStyleUrl],
    },
  ],
  nav: [{ group: "系统", path: samplePath }],
  slots: [],
}

const onnxBundle = {
  id: "batteryland.onnx-export",
  version: "1.0.0",
  mode: "declarative",
  activation: "reload",
  pages: [],
  nav: [],
  slots: [
    {
      slot: "experiment.detail.actions",
      action: "export-onnx-fp32",
      label: "导出 ONNX（FP32）",
      kind: "download",
      path: "/experiments/{experiment_id}/export?precision=fp32",
    },
    {
      slot: "experiment.detail.actions",
      action: "export-onnx-fp16",
      label: "导出 ONNX（FP16）",
      kind: "download",
      path: "/experiments/{experiment_id}/export?precision=fp16",
    },
    {
      slot: "experiment.detail.actions",
      action: "export-onnx-int8",
      label: "导出 ONNX（INT8）",
      kind: "download",
      path: "/experiments/{experiment_id}/export?precision=int8",
    },
  ],
}

const sampleModule = `
export default function mount(root) {
  const section = document.createElement("section");
  section.className = "bl-sample-ui";
  section.dataset.bundleMounted = "true";
  const heading = document.createElement("h2");
  heading.textContent = "捆绑包界面样例";
  const note = document.createElement("p");
  note.textContent = "这个页面来自热插拔的第一方界面模块。";
  section.append(heading, note);
  root.replaceChildren(section);
  return () => section.remove();
}
`

const sampleStyle = `
.bl-sample-ui {
  padding: 1rem;
  border: 1px solid rgb(120, 120, 120);
  border-radius: 0.5rem;
}
.bl-sample-ui h2 { margin: 0; font-size: 1rem; }
`

const completedId = "55555555-5555-4555-8555-555555555555"
const timestamp = "2026-10-26T03:00:00Z"

function experiment(id: string) {
  return {
    id,
    name: "导出测试实验",
    kind: "train",
    state: "succeeded",
    revision: 1,
    created_at: timestamp,
    requested_device: "auto",
    effective_device: "cuda:0",
    actual_device: "cuda:0",
    actual_gpu_uuid: null,
    execution: null,
    collection: { status: "ready", error: null },
    version: 1,
    experiment_id: id,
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
}

/** Core data-page reads, so the post-rollback smoke visit stays inside the shell. */
function dataPageFallback(path: string) {
  if (path === "/data-sources") {
    return envelope({ items: [], total: 0, page: 1, page_size: 200 })
  }
  if (path === "/splits") {
    return envelope({ items: [], total: 0, page: 1, page_size: 1 })
  }
  if (path === "/logical-datasets") {
    return envelope({ items: [], total: 0, page: 1, page_size: 50 })
  }
  if (path === "/dataset-roots") return envelope([])
  return envelope({})
}

async function routeCatalog(page: Page, state: { enabled: boolean }, onRequest?: () => void) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")

    if (path === "/bundles/ui") {
      onRequest?.()
      return route.fulfill({
        ...envelope({ bundles: state.enabled ? [sampleBundle] : [] }),
        headers: { "cache-control": "no-store" },
      })
    }
    if (path === `/bundles/${sampleBundleId}/assets/ui/page.js`) {
      return route.fulfill({ status: 200, contentType: "text/javascript", body: sampleModule })
    }
    if (path === `/bundles/${sampleBundleId}/assets/ui/page.css`) {
      return route.fulfill({ status: 200, contentType: "text/css", body: sampleStyle })
    }
    return route.fulfill(dataPageFallback(path))
  })
}

test("enabled sample bundle joins the nav and mounts on reload, then disappears when disabled", async ({
  page,
}) => {
  const state = { enabled: true }
  let catalogRequests = 0
  await routeCatalog(page, state, () => {
    catalogRequests += 1
  })

  await page.goto(samplePath)

  const navLink = page.getByRole("link", { name: "热加载样例" })
  await expect(navLink).toBeVisible()
  await expect(page.getByRole("heading", { name: "捆绑包界面样例" })).toBeVisible()
  await expect(page.getByText("这个页面来自热插拔的第一方界面模块。")).toBeVisible()
  await expect(page.locator(`link[href="${sampleStyleUrl}"]`)).toHaveCount(1)
  await expect(page).toHaveTitle("热加载样例 · BatteryLand")

  const requestsBeforeReload = catalogRequests
  await page.reload()

  await expect(page.getByRole("link", { name: "热加载样例" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "捆绑包界面样例" })).toBeVisible()
  await expect(page.locator(`link[href="${sampleStyleUrl}"]`)).toHaveCount(1)
  expect(catalogRequests).toBeGreaterThan(requestsBeforeReload)

  state.enabled = false
  await page.reload()

  await expect(page.getByRole("link", { name: "热加载样例" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "页面不存在" })).toBeVisible()
  await expect(page.getByText("这个地址没有对应的页面。")).toBeVisible()

  await page.goto("/data")
  await expect(page.getByRole("heading", { name: "电池与数据集" })).toBeVisible()
  await expect(page.getByRole("link", { name: "电池与数据集" })).toBeVisible()
  await expect(page.getByRole("link", { name: "热加载样例" })).toHaveCount(0)
})

test("slot-driven export actions replace the hard-coded menu and fall back when absent", async ({ page }) => {
  let uiCatalog: unknown = { bundles: [onnxBundle] }
  const exportRequests: string[] = []

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")

    if (path === "/bundles/ui") {
      return route.fulfill({
        ...envelope(uiCatalog),
        headers: { "cache-control": "no-store" },
      })
    }
    if (path === `/validated-experiments/${completedId}`) {
      return route.fulfill(envelope(experiment(completedId)))
    }
    if (path === `/experiments/${completedId}/artifacts`) return route.fulfill(envelope([]))
    if (path === `/experiments/${completedId}/results`) {
      return route.fulfill(
        envelope({
          available: false,
          version: null,
          reason: "暂无可读取的结果。",
          metrics: [],
          predictions: [],
          warnings: [],
        }),
      )
    }
    if (path === `/experiments/${completedId}/logs`) {
      return route.fulfill(
        envelope({
          stream: "console",
          text: "训练完成",
          next_cursor: "0",
          eof: true,
          state: "succeeded",
        }),
      )
    }
    if (path === `/experiments/${completedId}/export`) {
      exportRequests.push(url.toString())
      return route.fulfill({ status: 200, contentType: "application/zip", body: "zip" })
    }
    return route.fulfill(envelope({ detail: `Unmocked ${path}` }, 404))
  })

  await page.goto(`/experiments/${completedId}`)
  await expect(page.getByRole("heading", { name: "导出测试实验" })).toBeVisible()

  await page.getByRole("button", { name: "导出模型" }).click()
  const slotMenu = page.getByRole("menu")
  await expect(slotMenu.getByRole("menuitem", { name: "导出 ONNX（FP32）" })).toBeVisible()
  await expect(slotMenu.getByRole("menuitem", { name: "导出 ONNX（FP16）" })).toBeVisible()
  await expect(slotMenu.getByRole("menuitem", { name: "导出 ONNX（INT8）" })).toBeVisible()
  await expect(slotMenu.getByRole("menuitem", { name: "ONNX · FP32" })).toHaveCount(0)

  const downloadRequest = page.waitForRequest(
    (request) => new URL(request.url()).pathname === `/api/v1/experiments/${completedId}/export`,
  )
  await slotMenu.getByRole("menuitem", { name: "导出 ONNX（FP32）" }).click()
  const request = await downloadRequest
  expect(new URL(request.url()).searchParams.get("precision")).toBe("fp32")

  uiCatalog = { bundles: [] }
  await page.reload()
  await expect(page.getByRole("heading", { name: "导出测试实验" })).toBeVisible()

  await page.getByRole("button", { name: "导出模型" }).click()
  const fallbackMenu = page.getByRole("menu")
  await expect(fallbackMenu.getByRole("menuitem", { name: "ONNX · FP32" })).toBeVisible()
  await expect(fallbackMenu.getByRole("menuitem", { name: "ONNX · FP16" })).toBeVisible()
  await expect(fallbackMenu.getByRole("menuitem", { name: "ONNX · INT8" })).toBeVisible()
  await expect(fallbackMenu.getByRole("menuitem", { name: "导出 ONNX（FP32）" })).toHaveCount(0)
  expect(exportRequests).toHaveLength(1)
})
