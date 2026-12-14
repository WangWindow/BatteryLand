import { expect, type Page, type Route, test } from "@playwright/test"
import { success } from "./fixtures"

const now = "2026-10-25T10:00:00Z"
const calceSourceId = "11111111-1111-4111-8111-111111111111"
const lcoSourceId = "22222222-2222-4222-8222-222222222222"

const sources = [
  {
    id: calceSourceId,
    name: "CALCE",
    root_alias: "lab",
    group_prefix: "CALCE",
    revision: 1,
    battery_count: 2,
    available_battery_count: 2,
    dataset_count: 0,
    availability: "available",
    created_at: now,
  },
  {
    id: lcoSourceId,
    name: "LCO",
    root_alias: "battery_life",
    group_prefix: "LCO",
    revision: 1,
    battery_count: 1,
    available_battery_count: 1,
    dataset_count: 0,
    availability: "available",
    created_at: now,
  },
]

const roots = [
  {
    root_alias: "battery_life",
    path: "/srv/battery_life",
    availability: "available",
    descriptor: { present: false, datasets: [], issues: [] },
  },
  {
    root_alias: "lab",
    path: "/srv/lab-data",
    availability: "available",
    descriptor: {
      present: true,
      schema_version: 1,
      name: "实验室数据",
      description: "实验室处理后的电池数据。",
      owner: "数据管理员",
      version: "2024-06",
      datasets: [{ name: "CALCE", description: "CALCE 主数据集。", category: "benchmark" }],
      issues: [],
    },
  },
  {
    root_alias: "broken",
    path: "/srv/broken",
    availability: "missing",
    descriptor: {
      present: true,
      schema_version: 1,
      name: "待修复的数据",
      description: "标签目录尚未创建。",
      owner: "数据管理员",
      version: "2024-07",
      datasets: [],
      issues: [
        {
          code: "missing_directory",
          message: "labels directory does not exist",
          path: "metadata/Life labels",
        },
      ],
    },
  },
]

const split = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "CALCE",
  sources: [{ id: calceSourceId, root_alias: "lab", revision: 1, source_revision: 1 }],
  origin: "builtin",
  source_ref: "datasets/batteryLife/data_split/CALCE.json",
  read_only: true,
  execution_ready: true,
  resolution: { matched: 2, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 1, val: 1, test: 0 },
  payload: null,
  statistics: null,
  created_at: now,
}

async function mockApi(
  page: Page,
  rootHandler?: (request: number, route: Route) => Promise<unknown> | unknown,
) {
  let rootRequests = 0
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")

    if (request.method() === "GET" && path === "/data-sources") {
      return success(route, { items: sources, total: sources.length, page: 1, page_size: 200 })
    }
    if (request.method() === "GET" && path === "/catalog/status") {
      return success(route, {
        state: "ready",
        generation: 1,
        file_count: 3,
        source_count: 2,
        started_at: now,
        completed_at: now,
        error: null,
      })
    }
    if (request.method() === "GET" && path === "/dataset-roots") {
      rootRequests += 1
      if (rootHandler) return rootHandler(rootRequests, route)
      return success(route, roots)
    }
    if (request.method() === "GET" && path === "/splits") {
      return success(route, { items: [split], total: 1, page: 1, page_size: 30 })
    }
    return success(route, {})
  })
}

test("a folder marquee adds whole folders and Alt subtracts without opening one", async ({ page }) => {
  await mockApi(page)
  await page.goto("/data")
  const grid = page.getByRole("list", { name: "全部文件夹" })
  const start = await grid.boundingBox()
  const end = await page.getByRole("button", { name: "打开 LCO" }).boundingBox()
  if (!start || !end) throw new Error("Folder grid is not visible")
  await page.mouse.move(start.x + 4, start.y + 4)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByText("3 个电池 · 2 个数据源")).toBeVisible()

  await page.keyboard.down("Alt")
  await page.mouse.down()
  await page.mouse.move(end.x + end.width / 2 + 20, end.y + end.height / 2 + 20, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up("Alt")
  await expect(grid.getByRole("checkbox", { name: "选择整个 CALCE" })).toBeChecked()
  await expect(grid.getByRole("checkbox", { name: "选择整个 LCO" })).not.toBeChecked()
  await expect(page.getByText("2 个电池 · 1 个数据源")).toBeVisible()
})

test("shows folder descriptions on hover and expands descriptor issues on demand", async ({ page }) => {
  await mockApi(page)
  await page.goto("/data")

  await expect(page.getByRole("button", { name: "打开 CALCE" })).toHaveAttribute("title", /CALCE 主数据集。/)
  await expect(page.getByText("/srv/lab-data")).toHaveCount(0)
  await expect(page.getByText(/描述文件是可选的/)).toHaveCount(0)
  const issue = page.getByText(/metadata\/Life labels：labels directory does not exist/)
  await expect(issue).toBeHidden()
  await page.getByText("待修复的数据 · 描述文件有误").click()
  await expect(issue).toBeVisible()

  await page.getByRole("button", { name: "数据集划分", exact: true }).click()
  await expect(page).toHaveURL(/view=datasets/)
  await expect(page.getByText("CALCE 主数据集。")).toBeVisible()
})

test("a failed roots request keeps the datasets and can be retried", async ({ page }) => {
  let failing = true
  await mockApi(page, async (_request, route) => {
    if (failing)
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: 1, message: "服务暂时不可用" }),
      })
    return success(route, roots)
  })

  await page.goto("/data")

  await expect(page.getByText("数据根目录加载失败：服务暂时不可用")).toBeVisible()
  await expect(page.getByText("CALCE", { exact: true })).toBeVisible()

  failing = false
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(page.getByRole("button", { name: "打开 CALCE" })).toHaveAttribute("title", /CALCE 主数据集。/)
  await expect(page.getByText("数据根目录加载失败：服务暂时不可用")).not.toBeVisible()
})
