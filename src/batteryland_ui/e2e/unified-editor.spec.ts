import { expect, type Page, test } from "@playwright/test"
import { mockEditor } from "./fixtures"

// One YAML source, schema-backed completion, local diagnostics and a single
// column at every viewport width.

const splitId = "22222222-2222-4222-8222-222222222222"
const now = "2026-10-25T10:00:00Z"

const split = {
  id: splitId,
  name: "CALCE",
  sources: [],
  origin: "created",
  source_ref: null,
  read_only: false,
  execution_ready: true,
  resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 3,
  version: 3,
  counts: { train: 30, val: 6, test: 6 },
  payload: null,
  statistics: null,
  created_at: now,
}

const tasks = [
  { type: "BatteryLifeRun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
]

const editor = (page: Page) => page.getByRole("textbox", { name: "YAML 配置编辑器" })

test("starts with one YAML source and no form, tabs or permanent inspector", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  await expect(editor(page)).toBeEditable()
  await expect(editor(page)).toContainText("batteryland:")
  await expect(editor(page)).toContainText("task:\n  type:")
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toHaveCount(0)
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect(page.getByLabel("实验名称")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "结构化" })).toHaveCount(0)
  await expect(page.getByText("配置大纲")).toHaveCount(0)
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("BatteryLifeRun")
})

test("expands scopes, component types and parameters from the declarations", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const content = editor(page)
  await content.waitFor()
  await content.fill("batteryland:\n  name: CALCE\nmate:\n  seed: 1\ntask:\n  type: BatteryLifeRun\nmodel")
  await content.locator(".cm-line").last().click()
  await content.press("Control+Space")
  const scope = page
    .locator(".cm-tooltip-autocomplete li")
    .filter({ hasText: /^model/ })
    .first()
  await expect(scope).toBeVisible()
  await scope.click()
  await expect(content).toContainText("model:\n  type:")
  await page.waitForTimeout(300)

  await content.press("Control+Space")
  const type = page.locator(".cm-tooltip-autocomplete li").filter({ hasText: "CPMLP" }).first()
  await expect(type).toBeVisible()
  await type.click()
  await expect(content).toContainText("type: CPMLP")

  await content.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "mate:",
      "  seed: 1",
      "task:",
      "  type: BatteryLifeRun",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  await content.locator(".cm-line").filter({ hasText: /d_/ }).first().click()
  await page.waitForTimeout(1000)
  await content.press("Control+Space")
  const parameter = page.locator(".cm-tooltip-autocomplete li").filter({ hasText: "d_model" }).first()
  await expect(parameter).toBeVisible()
})

test("local lint marks unknown types, unresolved references and missing parameters", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const content = editor(page)
  await content.waitFor()
  await content.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "mate:",
      "  seed: 42",
      "  experiment: calce",
      "  device: auto",
      "task:",
      "  type: BatteryLifeRun",
      "loss:",
      "  type: GhostY",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_model: '@ghost'",
      "",
    ].join("\n"),
  )
  await expect(page.locator(".cm-lintRange-warning")).toHaveCount(1)
  await expect(page.locator(".cm-lintRange-error")).not.toHaveCount(0)
  await content.locator(".cm-lintRange-warning").hover()
  await expect(page.getByText(/未注册的组件类型 GhostY/)).toBeVisible()
  await page.mouse.move(2, 2)
  await page.waitForTimeout(500)
  await content.locator(".cm-lintRange-error").first().hover()
  await expect(page.getByText(/CPMLP 缺少/)).toBeVisible()
})

test("keeps one column and no permanent outline at narrow widths", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.setViewportSize({ width: 700, height: 900 })
  await page.goto("/experiments/new?split=")
  await expect(editor(page)).toBeEditable()
  const box = await editor(page).boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(400)
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toHaveCount(0)
  await expect(page.getByText("配置大纲")).toHaveCount(0)
})

test("renders the route error boundary instead of a blank page", async ({ page }) => {
  await page.route(/pages\/scheduler\./, (route) => route.abort("failed"))
  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "页面出现了一点问题" })).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole("button", { name: /重试/ })).toBeVisible()
  await expect(page.getByRole("link", { name: /返回数据页/ })).toBeVisible()
})
