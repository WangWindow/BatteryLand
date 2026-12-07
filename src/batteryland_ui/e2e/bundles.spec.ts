import { expect, test } from "@playwright/test"

const verified = {
  id: "batteryland.hello",
  name: "示例捆绑包",
  version: "1.0.0",
  kind: "capability",
  origin: "on_disk",
  status: "unregistered",
  verification: { ok: true, findings: [] },
}

const failing = {
  id: "batteryland.broken",
  name: "损坏捆绑包",
  version: "0.1.0",
  kind: "capability",
  origin: "registered",
  status: "disabled",
  verification: {
    ok: false,
    findings: [
      { severity: "error", message: "引用的文件不存在：backend/entry.py（入口文件）" },
      { severity: "warning", message: "未提供校验清单，只校验清单结构与引用文件。" },
    ],
  },
}

const manifest = {
  schema: 1,
  id: "batteryland.hello",
  name: "示例捆绑包",
  version: "1.0.0",
  description: "阶段 0 的完整清单样例。",
  author: "BatteryLand",
  license: "MIT",
  host: { api: ">=1.0 <2.0", python: ">=3.14", ui: "declarative-1" },
  kind: "capability",
  requires: [],
  permissions: {
    data_roots: ["read"],
    network: [],
    gpu: false,
    subprocess: false,
    storage_mb: 16,
    ui_slots: ["analysis.page"],
  },
  backend: { runtime: "bundle-env", entry: "backend/entry.py:register" },
  ui: { mode: "declarative", pages: [], nav: [], slots: [], assets: [] },
  activation: "hot",
  checksums: "checksums.json",
}

function routeBackend(items: unknown[]) {
  return async (page: import("@playwright/test").Page) => {
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname.replace("/api/v1", "")
      let data: unknown
      if (path === "/bundles") {
        data = { items, total: items.length, page: 1, page_size: 50 }
      } else if (path === "/bundles/batteryland.hello") {
        data = { ...verified, manifest, versions: ["1.0.0"] }
      } else if (path === "/bundles/batteryland.broken") {
        data = { ...failing, manifest: null, versions: ["0.1.0"] }
      }
      if (data === undefined) {
        return route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ message: `Unmocked ${path}` }),
        })
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data }),
      })
    })
  }
}

test("lists verified and failing bundles and opens their details", async ({ page }) => {
  await routeBackend([verified, failing])(page)

  await page.goto("/system/bundles")
  await expect(page.getByRole("heading", { name: "捆绑包", exact: true })).toBeVisible()
  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("示例捆绑包")
  await expect(rows.first()).toContainText("batteryland.hello")
  await expect(rows.first()).toContainText("通过")
  await expect(rows.nth(1)).toContainText("损坏捆绑包")
  await expect(rows.nth(1)).toContainText("未通过")

  await page.getByRole("button", { name: /损坏捆绑包/ }).click()
  await expect(page.getByText(/引用的文件不存在：backend\/entry.py（入口文件）/)).toBeVisible()
  await expect(page.getByText(/未提供校验清单，只校验清单结构与引用文件/)).toBeVisible()

  await page.getByRole("button", { name: /示例捆绑包/ }).click()
  await expect(page.getByText("清单校验通过")).toBeVisible()
  await page.getByRole("button", { name: /清单 JSON/ }).click()
  await expect(page.getByText(/"entry": "backend\/entry.py:register"/)).toBeVisible()
})

test("shows an empty state when no bundle is installed or found on disk", async ({ page }) => {
  await routeBackend([])(page)

  await page.goto("/system/bundles")
  await expect(page.getByText("暂无捆绑包")).toBeVisible()
  await expect(
    page.getByText("捆绑包为宿主增加可拆卸的能力，宿主从数据目录的 bundles/ 子目录和登记表读取它们。"),
  ).toBeVisible()
  await expect(page.getByText("0 项")).toBeVisible()
})
