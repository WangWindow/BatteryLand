import { expect, type Page, test } from "@playwright/test"
import { mockEditor } from "./fixtures"
import {
  editorContent,
  editorLines,
  expectHoverText,
  hoverRange,
  pickSuggestion,
  setYaml,
  suggestionRows,
  suggestions,
  yamlEditor,
} from "./monaco"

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

const editor = (page: Page) => yamlEditor(page)

test("starts with one YAML source and no form, tabs or permanent inspector", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  await expect(editor(page)).toBeEditable()
  await expect(editorContent(page)).toContainText("batteryland:")
  await expect(editorContent(page)).toContainText("task:")
  await expect(editorLines(page).filter({ hasText: /^\s*type:\s*$/ })).toHaveCount(1)
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toHaveCount(0)
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect(page.getByLabel("实验名称")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "结构化" })).toHaveCount(0)
  await expect(page.getByText("配置大纲")).toHaveCount(0)
  await expect(suggestions(page)).toContainText("BatteryLifeRun")
})

test("expands scopes, component types and parameters from the declarations", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const content = editor(page)
  await content.waitFor()
  await setYaml(page, "batteryland:\n  name: CALCE\nmate:\n  seed: 1\ntask:\n  type: BatteryLifeRun\nmodel")
  await editorLines(page).last().click()
  await page.keyboard.press("End")
  await page.keyboard.press("Control+Space")
  const scope = suggestionRows(page)
    .filter({ hasText: /^model/ })
    .first()
  await expect(scope).toBeVisible()
  await scope.click()
  await expect(editorContent(page)).toContainText("model:")
  await expect(editorLines(page).filter({ hasText: /^\s*type:\s*$/ })).toHaveCount(1)
  await page.waitForTimeout(300)

  await page.keyboard.press("Control+Space")
  await pickSuggestion(page, "CPMLP")
  await expect(editorContent(page)).toContainText("type: CPMLP")

  await setYaml(
    page,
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
  await editorLines(page).filter({ hasText: /d_/ }).first().click()
  await page.keyboard.press("End")
  await page.keyboard.press("Control+Space")
  await expect(suggestionRows(page).filter({ hasText: "d_model" }).first()).toBeVisible()
})

test("local lint marks unknown types, unresolved references and missing parameters", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const content = editor(page)
  await content.waitFor()
  await setYaml(
    page,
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
  await expect(page.locator(".squiggly-warning")).toHaveCount(1)
  await expect(page.locator(".squiggly-error")).not.toHaveCount(0)
  await hoverRange(page, page.locator(".squiggly-warning").first())
  await expectHoverText(page, /未注册的组件类型 GhostY/)
  await page.mouse.move(2, 2)
  await page.waitForTimeout(300)
  await hoverRange(page, page.locator(".squiggly-error").first())
  await expectHoverText(page, /CPMLP 缺少/)
})

test("keeps one column and no permanent outline at narrow widths", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.setViewportSize({ width: 700, height: 900 })
  await page.goto("/experiments/new?split=")
  await expect(editor(page)).toBeEditable()
  const box = await page.locator(".code-editor").boundingBox()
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
