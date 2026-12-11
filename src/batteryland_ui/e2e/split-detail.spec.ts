import { expect, type Page, test } from "@playwright/test"
import { success } from "./fixtures"

const now = "2026-12-12T10:00:00Z"
const splitId = "33333333-3333-4333-8333-333333333333"
const sourceId = "11111111-1111-4111-8111-111111111111"

function scope(sampleCount: number, attribute: string) {
  return {
    sample_count: sampleCount,
    attributes: {
      [attribute]: {
        kind: "numeric",
        valid_count: sampleCount,
        missing_count: 0,
        unsupported_count: 0,
        min: 1,
        max: 2,
        mean: 1.5,
        categories: null,
      },
    },
  }
}

const split = {
  id: splitId,
  name: "CALCE",
  sources: [{ id: sourceId, root_alias: "lab", revision: 1, source_revision: 1 }],
  origin: "builtin",
  source_ref: "datasets/batteryLife/data_split/CALCE.json",
  read_only: true,
  execution_ready: true,
  resolution: { matched: 3, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 1, val: 1, test: 1 },
  payload: {
    train: ["battery-train"],
    val: ["battery-val"],
    test: ["battery-test"],
  },
  statistics: {
    schema_version: 1,
    scopes: {
      all: scope(3, "all_attr"),
      train: scope(1, "train_attr"),
      val: scope(1, "val_attr"),
      test: scope(1, "test_attr"),
    },
  },
  created_at: now,
}

function battery(id: string, fileName: string) {
  return {
    id,
    source_id: sourceId,
    file_name: fileName,
    relative_key: `CALCE/${fileName}`,
    parent_battery_id: null,
    metadata: {},
    availability: "available",
    file_size_bytes: 1024,
    modified_at_ns: null,
    created_at: now,
  }
}

const batteries: Record<string, ReturnType<typeof battery>> = {
  train: battery("battery-train", "train.pkl"),
  val: battery("battery-val", "val.pkl"),
  test: battery("battery-test", "test.pkl"),
}

async function mockApi(page: Page) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")

    if (request.method() === "GET" && path === "/data-sources") {
      return success(route, { items: [], total: 0, page: 1, page_size: 200 })
    }
    if (request.method() === "GET" && path === "/dataset-roots") {
      return success(route, [])
    }
    if (request.method() === "GET" && path === "/splits") {
      return success(route, { items: [split], total: 1, page: 1, page_size: 30 })
    }
    if (request.method() === "GET" && path === `/splits/${splitId}`) {
      return success(route, split)
    }
    if (request.method() === "GET" && path === `/splits/${splitId}/members`) {
      const partition = url.searchParams.get("partition")
      const items = partition ? [batteries[partition]] : Object.values(batteries)
      return success(route, { items, total: items.length, page: 1, page_size: 100 })
    }
    return success(route, {})
  })
}

test("partition tabs change statistics, labels and the member list together", async ({ page }) => {
  await mockApi(page)
  await page.goto(`/data?view=datasets&open=${splitId}`)

  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("tab", { name: /全部/ })).toHaveAttribute("aria-selected", "true")
  await expect(dialog.getByRole("tab", { name: /全部/ })).toContainText("3")
  await expect(dialog.getByRole("tab", { name: /验证集/ })).toContainText("1")
  await expect(dialog.getByText("all_attr")).toBeVisible()

  await dialog.getByRole("button", { name: "查看电池成员" }).click()
  await expect(dialog.getByText("train.pkl", { exact: true })).toBeVisible()
  await expect(dialog.getByText("val.pkl", { exact: true })).toBeVisible()
  await expect(dialog.getByText("test.pkl", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("row").filter({ hasText: "train.pkl" }).getByText("训练集")).toBeVisible()

  await dialog.getByRole("tab", { name: /验证集/ }).click()

  await expect(dialog.getByRole("tab", { name: /验证集/ })).toHaveAttribute("aria-selected", "true")
  await expect(dialog.getByText("val_attr")).toBeVisible()
  await expect(dialog.getByText("all_attr")).not.toBeVisible()
  await expect(dialog.getByText("train.pkl", { exact: true })).not.toBeVisible()
  await expect(dialog.getByText("val.pkl", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("row").filter({ hasText: "val.pkl" }).getByText("验证集")).toBeVisible()

  await dialog.getByRole("tab", { name: /全部/ }).click()

  await expect(dialog.getByText("all_attr")).toBeVisible()
  await expect(dialog.getByText("train.pkl", { exact: true })).toBeVisible()
  await expect(dialog.getByText("test.pkl", { exact: true })).toBeVisible()
})
