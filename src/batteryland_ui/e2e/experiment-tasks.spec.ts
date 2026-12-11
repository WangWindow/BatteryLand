import { expect, type Page, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"

const splitId = "22222222-2222-4222-8222-222222222222"
const now = "2026-10-25T10:00:00Z"
const split = {
  id: splitId,
  name: "Three batteries",
  sources: [],
  origin: "created",
  source_ref: null,
  read_only: false,
  execution_ready: true,
  resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 3,
  version: 3,
  counts: { train: 3, val: 1, test: 1 },
  payload: null,
  statistics: null,
  created_at: now,
}

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "LPFT",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeEvaluate",
    kind: "evaluate",
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
  {
    type: "mytask",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
]

function yamlEditor(page: Page) {
  return page.getByRole("textbox", { name: "YAML 配置编辑器" })
}

test("task suggestions use catalog templates and fine-tune presets update YAML only", async ({ page }) => {
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    notFoundFallback: true,
  })
  await page.goto(`/experiments/new?split=${splitId}`)
  const yaml = yamlEditor(page)
  await expect(yaml).toContainText("BatteryLifeRun")

  // Clicking a task value exposes catalog candidates in the contextual panel.
  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeRun" }).click()
  await expect(page.getByRole("button", { name: /mytask/ })).toBeVisible()
  await page.getByRole("button", { name: /LPFT/ }).click()

  await expect(yaml).toContainText("type: LPFT")
  await expect(yaml).toContainText("lp_epochs: 10")
  await expect(yaml).toContainText("optimizer_LP")
  await expect(yaml).toContainText("scheduler_FT")
  await expect(yaml).toContainText("early_stop_LP")

  // Switching away from an edited task shape is confirmed before conversion.
  await yaml.locator(".cm-line").filter({ hasText: "LPFT" }).click()
  await page.getByRole("button", { name: /BatteryLifeFinetune/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("生成任务 YAML 模板")
  await dialog.getByRole("button", { name: "生成模板" }).click()

  await expect(yaml).toContainText("BatteryLifeFinetune")
  await expect(yaml).not.toContainText("optimizer_LP")
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()

  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeFinetune" }).click()
  await page.getByRole("button", { name: "知识蒸馏", exact: true }).click()
  await expect(yaml).toContainText("teacher_capture")
  await expect(yaml).toContainText("KDRegularization")

  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeFinetune" }).click()
  await page.getByRole("button", { name: "L2SP", exact: true }).click()
  await expect(yaml).toContainText("lambda_sp: 0.1")
  await expect(yaml).not.toContainText("teacher_capture")

  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeFinetune" }).click()
  await page.getByRole("button", { name: "标准", exact: true }).click()
  await expect(yaml).toContainText("loss:")
  await expect(yaml).not.toContainText("KDRegularization")
  await expect(yaml).not.toContainText("L2SP")
})

test("task catalog failures still leave standard task candidates available in YAML", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === "/training/tasks") {
      return route.fulfill({ status: 404, body: "unavailable" })
    }
    if (request.method() === "GET" && path === "/components") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/scheduler/resources") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    return route.fulfill({ status: 404, body: `Unmocked ${request.method()} ${path}` })
  })

  await page.goto(`/experiments/new?split=${splitId}`)
  const yaml = yamlEditor(page)
  await expect(yaml).toContainText("BatteryLifeRun")
  await expect(page.getByText(/任务目录暂不可用/)).toBeVisible()
  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeRun" }).click()
  await page.getByRole("button", { name: /BatteryLifeFinetune/ }).click()

  await expect(yaml).toContainText("BatteryLifeFinetune")
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
  await expect(page.getByRole("combobox")).toHaveCount(0)
})
