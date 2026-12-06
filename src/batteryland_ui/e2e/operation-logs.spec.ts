import { expect, test } from "@playwright/test"

type Entry = {
  id: string
  created_at: string
  category: string
  action: string
  target_kind: string
  target_id: string | null
  target_name: string | null
  summary: string
  detail: Record<string, unknown>
  actor: string | null
}

const categories = [
  { value: "experiment", label: "实验" },
  { value: "dataset", label: "数据集" },
  { value: "scheduler", label: "调度任务" },
]

const actions = ["创建实验", "导入数据集", "清理任务队列"]

/** Entry #n; larger n is newer, so the backend returns them in descending order. */
function entry(n: number): Entry {
  const category = categories[n % categories.length]
  const action = actions[n % actions.length]
  const name = `数据集 ${String(n).padStart(3, "0")}`
  const hasTarget = action !== "清理任务队列"
  return {
    id: `log-${String(n).padStart(4, "0")}`,
    created_at: new Date(Date.UTC(2026, 11, 5, 10, 0, 0) - n * 60_000).toISOString(),
    category: category.value,
    action,
    target_kind: category.value,
    target_id: hasTarget ? `target-${String(n).padStart(4, "0")}` : null,
    target_name: hasTarget ? name : null,
    summary:
      n % 10 === 0
        ? `${action} ${name}（含 3 条备注）`
        : `${action}${hasTarget ? ` ${name}` : "：训练 1 个"}`,
    detail: {},
    actor: null,
  }
}

function routeBackend(
  respond: (path: string, query: URLSearchParams) => { status: number; data: unknown } | undefined,
) {
  return async (page: import("@playwright/test").Page) => {
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.replace("/api/v1", "")
      const outcome = respond(path, url.searchParams)
      if (!outcome) {
        return route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
        })
      }
      return route.fulfill({
        status: outcome.status,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data: outcome.data }),
      })
    })
  }
}

test("lists newest first and reports the summary column honestly", async ({ page }) => {
  const total = 120
  await routeBackend((path, query) => {
    if (path === "/operation-logs/meta") return { status: 200, data: { categories } }
    if (path === "/operation-logs") {
      const pageNumber = Number(query.get("page") ?? "1")
      const pageSize = Number(query.get("page_size") ?? "50")
      const items: Entry[] = []
      for (let n = total; n >= 1; n--) items.push(entry(n))
      const start = (pageNumber - 1) * pageSize
      return {
        status: 200,
        data: {
          items: items.slice(start, start + pageSize),
          total,
          page: pageNumber,
          page_size: pageSize,
        },
      }
    }
    return undefined
  })(page)

  await page.goto("/system/operation-logs")
  await expect(page.getByRole("heading", { name: "操作日志" })).toBeVisible()
  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText("数据集 120")
  await expect(rows.first()).toContainText("实验")
  await expect(rows.first()).toContainText("含 3 条备注")
  await expect(rows.nth(1)).toContainText("调度任务")
  await expect(rows.nth(1)).toContainText("清理任务队列")
  await expect(rows.nth(1)).toContainText("训练 1 个")
  await expect(rows.nth(47)).toContainText("数据集 073")
  await expect(rows.nth(49)).toContainText("清理任务队列")
  await expect(page.getByText("120 项 · 第 1 / 3 页")).toBeVisible()

  await page.getByRole("button", { name: "下一页" }).click()
  await expect(rows.first()).toContainText("数据集 070")
  await expect(page.getByText("120 项 · 第 2 / 3 页")).toBeVisible()
})

test("search and category filter hit the endpoint with the right params", async ({ page }) => {
  const queries: { q: string; category: string; page: string; page_size: string }[] = []
  await routeBackend((path, query) => {
    if (path === "/operation-logs/meta") return { status: 200, data: { categories } }
    if (path === "/operation-logs") {
      queries.push({
        q: query.get("q") ?? "",
        category: query.get("category") ?? "",
        page: query.get("page") ?? "1",
        page_size: query.get("page_size") ?? "50",
      })
      const q = query.get("q") ?? ""
      const category = query.get("category") ?? ""
      const pageNumber = Number(query.get("page") ?? "1")
      const pageSize = Number(query.get("page_size") ?? "50")
      const items: Entry[] = []
      for (let n = 120; n >= 1; n--) {
        const item = entry(n)
        if (q && !`${item.action} ${item.target_name ?? ""}`.includes(q)) continue
        if (category && item.category !== category) continue
        items.push(item)
      }
      const start = (pageNumber - 1) * pageSize
      return {
        status: 200,
        data: {
          items: items.slice(start, start + pageSize),
          total: items.length,
          page: pageNumber,
          page_size: pageSize,
        },
      }
    }
    return undefined
  })(page)

  await page.goto("/system/operation-logs")
  await expect(page.locator("tbody tr").first()).toContainText("数据集 120")

  await page.getByRole("textbox", { name: "搜索操作日志" }).fill("数据集 042")
  await expect(page.locator("tbody tr")).toHaveCount(1)
  await expect(page.locator("tbody tr").first()).toContainText("数据集 042")
  expect(queries.at(-1)).toMatchObject({ q: "数据集 042", page: "1" })

  await page.getByRole("combobox", { name: "操作类别" }).selectOption("experiment")
  await expect(page.locator("tbody tr")).toHaveCount(1)
  expect(queries.at(-1)).toMatchObject({ q: "数据集 042", category: "experiment", page: "1" })
})

test("shows an empty state when the log has no entries", async ({ page }) => {
  await routeBackend((path) => {
    if (path === "/operation-logs/meta") return { status: 200, data: { categories } }
    if (path === "/operation-logs") {
      return { status: 200, data: { items: [], total: 0, page: 1, page_size: 50 } }
    }
    return undefined
  })(page)

  await page.goto("/system/operation-logs")
  await expect(page.getByText("暂无操作记录")).toBeVisible()
  await expect(page.getByText("执行创建、编辑、删除等操作后会在这里留痕。")).toBeVisible()
  await expect(page.getByText("0 项")).toBeVisible()
})
