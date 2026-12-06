import { expect, type Page, type Route, test } from "@playwright/test"

const now = "2026-10-25T10:00:00Z"
const baseSplitId = "33333333-3333-4333-8333-333333333333"
const splitId = "44444444-4444-4444-8444-444444444444"
const baseFiles = ["cell-a.csv", "cell-b.csv", "cell-c.csv"]

const baseSplit = {
  id: baseSplitId,
  name: "CALCE",
  sources: [],
  origin: "builtin",
  read_only: true,
  execution_ready: true,
  resolution: { matched: 3, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 3, val: 1, test: 1 },
  payload: null,
  statistics: null,
  created_at: now,
}

const battery = (id: string, fileName: string) => ({
  id,
  source_id: "src-1",
  file_name: fileName,
  relative_key: fileName,
  parent_battery_id: null,
  metadata: {},
  availability: "available",
  file_size_bytes: 1024,
  modified_at_ns: null,
  created_at: now,
})

function splitSizes(total: number, clients: number): number[] {
  const base = Math.floor(total / clients)
  const extra = total % clients
  return Array.from({ length: clients }, (_, index) => base + (index < extra ? 1 : 0))
}

function previewFor(body: Record<string, unknown>) {
  const count = typeof body.client_count === "number" ? body.client_count : 2
  return {
    dataset: "CALCE",
    method: body.method,
    seed: typeof body.seed === "number" ? body.seed : 12345,
    client_count: count,
    ratio: body.ratio ?? null,
    alpha: body.alpha ?? null,
    clients: splitSizes(baseFiles.length, count).map((memberCount, index) => ({
      name: `client-${index + 1}`,
      member_count: memberCount,
      labelled_count: memberCount,
      labels: { minimum: 10 + index, median: 12 + index, maximum: 16 + index },
    })),
    val_count: 1,
    test_count: 1,
  }
}

function success(route: Route, data: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, message: "ok", data }),
  })
}

function failure(route: Route, message: string, fields: { path: string; message: string }[] = []) {
  return route.fulfill({
    status: 422,
    contentType: "application/json",
    body: JSON.stringify({ code: 1001, message, data: { error: "invalid_input", fields } }),
  })
}

async function mockApi(
  page: Page,
  options: { previewFails?: boolean; baseSplitMissing?: boolean } = {},
): Promise<{
  items: unknown[]
  previewBodies: Record<string, unknown>[]
  createBodies: Record<string, unknown>[]
}> {
  const state = {
    items: [] as unknown[],
    previewBodies: [] as Record<string, unknown>[],
    createBodies: [] as Record<string, unknown>[],
  }

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const method = request.method()
    const body = method === "POST" ? (request.postDataJSON() as Record<string, unknown>) : {}

    if (method === "GET" && path === "/splits") {
      const items = options.baseSplitMissing ? [] : [baseSplit]
      return success(route, { items, total: items.length, page: 1, page_size: 200 })
    }
    if (method === "GET" && path === `/splits/${baseSplitId}`) {
      return options.baseSplitMissing
        ? route.fulfill({
            status: 404,
            contentType: "application/json",
            body: JSON.stringify({ code: 1004, message: "Split not found", data: { error: "not_found" } }),
          })
        : success(route, baseSplit)
    }
    if (method === "GET" && path === "/federated-splits") {
      return success(route, { items: state.items, total: state.items.length, page: 1, page_size: 30 })
    }
    if (method === "POST" && path === "/federated-splits/preview") {
      state.previewBodies.push(body)
      if (options.previewFails) {
        return failure(route, "Request validation failed", [
          { path: "body", message: "Value error, the base split is missing" },
        ])
      }
      return success(route, previewFor(body))
    }
    if (method === "POST" && path === "/federated-splits") {
      state.createBodies.push(body)
      if (!body.name) {
        return failure(route, "Request validation failed", [
          { path: "body.name", message: "String should have at least 1 character" },
        ])
      }
      const created = {
        id: splitId,
        name: body.name,
        dataset: "CALCE",
        base_split_id: baseSplitId,
        base_split_version: 1,
        content_hash: "hash-1",
        method: body.method,
        seed: typeof body.seed === "number" ? body.seed : 12345,
        client_count: 2,
        ratio: null,
        alpha: null,
        revision: 1,
        counts: { clients: 2, members: 3, val: 1, test: 1 },
        payload: null,
        created_at: now,
        updated_at: now,
      }
      state.items.push(created)
      return success(route, created, 201)
    }
    if (method === "GET" && path === `/federated-splits/${splitId}`) {
      return success(route, {
        ...(state.items[0] ?? {}),
        name: "联邦等分",
        seed: 42,
        payload: {
          dataset: "CALCE",
          clients: [
            { name: "client-1", files: ["cell-a.csv", "cell-b.csv"] },
            { name: "client-2", files: ["cell-c.csv"] },
          ],
          val: ["val-1.csv"],
          test: ["test-1.csv"],
        },
      })
    }
    if (method === "GET" && path === `/federated-splits/${splitId}/members`) {
      const client = url.searchParams.get("client") ?? ""
      const q = (url.searchParams.get("q") ?? "").toLowerCase()
      const files = client === "client-2" ? ["cell-c.csv"] : ["cell-a.csv", "cell-b.csv"]
      const items = files
        .filter((name) => name.toLowerCase().includes(q))
        .map((name, index) => battery(`${client}-${index}`, name))
      return success(route, { items, total: items.length, page: 1, page_size: 100 })
    }
    if (method === "DELETE" && path === `/federated-splits/${splitId}`) {
      state.items = []
      return success(route, { deleted: true })
    }
    return success(route, {})
  })
  return state
}

test("create with live preview, then list, detail, client members and delete", async ({ page }) => {
  const state = await mockApi(page)
  await page.goto("/data/federated")

  await expect(page.getByRole("heading", { name: "联邦划分" })).toBeVisible()
  await expect(page.getByText("还没有联邦划分")).toBeVisible()

  await page.locator("header").getByRole("button", { name: "新建联邦划分" }).click()
  await expect(page.getByRole("heading", { name: "新建联邦划分" })).toBeVisible()

  // The preview works before any name is typed.
  await page.getByLabel("基础划分").selectOption({ label: "CALCE · v1" })
  await expect(page.getByText("client-1")).toBeVisible()
  await expect(page.getByText("client-4")).toBeVisible()

  // A parameter error is shown next to its field and clears the stale preview.
  await page.getByLabel("客户端数量").fill("1")
  await expect(page.getByText("客户端数量需在 2 到 10000 之间")).toBeVisible()
  await expect(page.getByText("client-1")).toBeHidden()

  await page.getByLabel("客户端数量").fill("2")
  await expect(page.getByText("client-1")).toBeVisible()
  await expect(page.getByText("client-2")).toBeVisible()
  expect(state.previewBodies[0].name).toBe("")
  expect(state.previewBodies.at(-1)?.client_count).toBe(2)

  await page.getByLabel("名称", { exact: true }).fill("联邦等分")
  await page.getByLabel("随机种子（可选）").fill("42")
  await page.getByRole("button", { name: "创建联邦划分" }).click()

  // Creating opens the detail modal with the generation facts.
  await expect(page.getByText("随机种子")).toBeVisible()
  await expect(page.getByText("42", { exact: true })).toBeVisible()
  await expect(page.getByText("2 / 3", { exact: true })).toBeVisible()
  await expect(page.getByText("1 / 1", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog").getByText("随机等分")).toBeVisible()
  // The base split is resolved by its own id, not looked up among the summaries.
  await expect(page.getByRole("dialog").getByText("CALCE · v1")).toBeVisible()

  // Client rows carry the reproduced label statistics.
  await expect(page.getByText("10 / 12 / 16")).toBeVisible()
  await expect(page.getByText("11 / 13 / 17")).toBeVisible()

  // Selecting a client loads its paged, searchable members.
  await page.getByRole("button", { name: "client-1", exact: true }).click()
  await expect(page.getByText("cell-a.csv")).toBeVisible()
  await expect(page.getByText("cell-b.csv")).toBeVisible()
  await page.getByLabel("搜索 client-1 的成员").fill("b")
  await expect(page.getByText("cell-b.csv")).toBeVisible()
  await expect(page.getByText("cell-a.csv")).toBeHidden()

  // Back on the list, the new split shows method, counts and its base split.
  await page.getByRole("button", { name: "关闭" }).click()
  await expect(page.getByRole("heading", { name: "联邦划分" })).toBeVisible()
  await expect(page.getByRole("button", { name: "联邦等分", exact: true })).toBeVisible()
  await expect(page.getByText("CALCE · v1")).toBeVisible()

  // Delete with a confirmation.
  await page.getByRole("button", { name: "删除 联邦等分" }).click()
  await expect(page.getByText("确定删除“联邦等分”吗？此操作无法撤销。")).toBeVisible()
  await page.getByRole("button", { name: "删除联邦划分" }).click()
  await expect(page.getByText("还没有联邦划分")).toBeVisible()
  expect(state.createBodies[0]).toMatchObject({
    name: "联邦等分",
    method: "random",
    client_count: 2,
    seed: 42,
    ratio: null,
    alpha: null,
  })
})

test("when the base split is gone the detail keeps member counts only", async ({ page }) => {
  const state = await mockApi(page, { previewFails: true, baseSplitMissing: true })
  state.items.push({
    id: splitId,
    name: "旧划分",
    dataset: "CALCE",
    base_split_id: baseSplitId,
    base_split_version: 1,
    content_hash: "hash-2",
    method: "dirichlet",
    seed: 7,
    client_count: 2,
    ratio: null,
    alpha: 1,
    revision: 1,
    counts: { clients: 2, members: 3, val: 1, test: 1 },
    payload: {
      dataset: "CALCE",
      clients: [
        { name: "client-1", files: ["cell-a.csv", "cell-b.csv"] },
        { name: "client-2", files: ["cell-c.csv"] },
      ],
      val: ["val-1.csv"],
      test: ["test-1.csv"],
    },
    created_at: now,
    updated_at: now,
  })

  await page.goto("/data/federated")
  await page.getByRole("button", { name: "旧划分", exact: true }).click()

  await expect(page.getByRole("dialog").getByText("Alpha")).toBeVisible()
  await expect(page.getByRole("dialog").getByText("已删除")).toBeVisible()
  await expect(page.getByText("标签统计依赖基础划分")).toBeVisible()
  await expect(page.getByText("10 / 12 / 16")).toBeHidden()
  await expect(page.getByRole("button", { name: "client-1", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "client-2", exact: true }).click()
  await expect(page.getByText("cell-c.csv")).toBeVisible()
})
