import { expect, type Page, type Route, test } from "@playwright/test"

// The unified configuration card: one outline for bindings and all scopes,
// the 结构化/YAML switch, catalog-driven completion, inline lint markers,
// Literal selects, reference datalists and the route error boundary.

const splitId = "22222222-2222-4222-8222-222222222222"
const now = "2026-10-25T10:00:00Z"

function envelope(data: unknown, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify({ code: 0, message: "ok", data }) }
}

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

function component(scope: string, type: string, params: unknown[] = []) {
  return {
    id: `${scope}-${type}`,
    scope,
    type,
    provider_commit: "pinned",
    source_hash: null,
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params },
  }
}

const components = [
  component("model", "CPMLP", [
    { name: "d_model", annotation: "int", required: true, configurable: true },
    {
      name: "dropout",
      annotation: "float",
      required: false,
      has_default: true,
      default: 0,
      configurable: true,
    },
  ]),
  component("loss", "mse", [
    {
      name: "reduction",
      annotation: `Literal["mean", "sum"]`,
      required: false,
      has_default: true,
      default: "mean",
      configurable: true,
    },
  ]),
  component("optimizers", "adamBuilder", [
    { name: "model", annotation: "str", required: true, configurable: true },
    { name: "lr", annotation: "float", required: true, configurable: true },
  ]),
  component("schedulers", "oneCycleLRBuilder"),
  component("metric", "mape"),
  component("metric", "mae"),
  component("datafactory", "BatteryLifeDatasetFactory", [
    { name: "dataset", annotation: "str", required: true, configurable: true },
    {
      name: "batch_size",
      annotation: "int",
      required: false,
      has_default: true,
      default: 16,
      configurable: true,
    },
  ]),
  component("runtime", "accelerator"),
  component("validate", "batteryLifeValidate"),
  component("others", "earlystop"),
]

const tasks = [
  { type: "batteryliferun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
  {
    type: "batterylifeevaluate",
    kind: "evaluate",
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
]

async function mockEditor(page: Page) {
  await page.route("**/api/v1/**", async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    const method = route.request().method()
    if (path === "/training/tasks") return route.fulfill(envelope(tasks))
    if (path === "/components") return route.fulfill(envelope(components))
    if (path === "/scheduler/resources") return route.fulfill(envelope([]))
    if (path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    if (method === "POST" && path === "/training/validation") {
      return route.fulfill(
        envelope({
          valid: true,
          config: {},
          split: {},
          split_text: "{}",
          split_id: splitId,
          split_version: 3,
          receipt: { execution_supported: true },
          execution_supported: true,
          limitations: [],
          checkpoint: null,
        }),
      )
    }
    return route.fulfill(envelope({}))
  })
}

const nav = (page: Page) => page.locator('nav[aria-label="配置条目"]')

test("shows the whole configuration as one outline with bindings inside", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  const items = await nav(page).locator("button").allTextContents()
  expect(items.map((item) => item.replace(/\d+$/, "").trim())).toEqual([
    "基本信息",
    "任务",
    "数据",
    "模型",
    "运行设置",
    "优化器",
    "学习率调度",
    "损失函数",
    "评估指标",
    "运行环境",
    "验证器",
    "扩展组件",
  ])

  // 基本信息 keeps the name; 任务 carries the type and the capability badge.
  await expect(page.getByLabel("实验名称")).toHaveValue("CALCE 实验")
  await page.getByRole("button", { name: "任务", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
  await expect(page.getByText("可运行")).toBeVisible()

  // 数据 carries the dataset binding above the data-factory parameters.
  await page.getByRole("button", { name: "数据", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "数据集" })).toContainText("CALCE")
  await expect(page.getByRole("heading", { name: "数据处理" })).toBeVisible()
  await expect(page.getByLabel(/^dataset/)).toBeDisabled()
})

test("switching 结构化 and YAML keeps every edit", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  await page.getByLabel("随机种子").fill("7")

  await page.getByRole("button", { name: "YAML", exact: true }).click()
  const content = page.locator(".cm-content").first()
  await expect(content).toContainText("seed: 7")
  await expect(page.getByText(/不包含在 YAML 文本/)).toBeVisible()
  await expect(page.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
  await expect(page.getByRole("combobox", { name: "数据集" })).toContainText("CALCE")

  await content.click()
  await content.fill("mate:\n  seed: 9\n  device: auto\n")
  await page.getByRole("button", { name: "结构化" }).click()
  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  await expect(page.getByLabel("随机种子")).toHaveValue("9")
})

test("completes YAML from the component catalog and inserts a parameter", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "YAML", exact: true }).click()
  const content = page.locator(".cm-content").first()
  await content.click()
  // Pre-fill the structure (fill bypasses CodeMirror's auto-indent), then type
  // only the parameter key so the completion popup offers catalog fields.
  await content.fill("loss:\n  type: mse\n  params:\n    ")
  await page.keyboard.type("redu", { delay: 40 })

  const popup = page.locator(".cm-tooltip-autocomplete")
  await expect(popup).toBeVisible()
  const option = popup.locator("li[role='option']", { hasText: "reduction" })
  await expect(option).toBeVisible()
  // Clicking the candidate is deterministic; Enter races the query state.
  await option.click()

  await expect(content).toContainText("reduction")
  await expect(page.getByRole("button", { name: "结构化" })).toBeEnabled()
})

test("marks unknown types, unresolved references and missing required parameters", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "YAML", exact: true }).click()
  const content = page.locator(".cm-content").first()
  await content.click()
  await content.fill("loss:\n  type: GhostY\nmodel:\n  type: CPMLP\n  params:\n    dropout: '@ghost'\n")

  // Unknown type and missing required parameter are warnings; the unresolved
  // @reference is an error.
  await expect(page.locator(".cm-lintRange-warning")).toHaveCount(2)
  await expect(page.locator(".cm-lintRange-error")).toHaveCount(1)

  await content.fill("model:\n  type: CPMLP\n  params:\n    d_model: 64\n")
  await expect(page.locator(".cm-lintRange")).toHaveCount(0)
})

test("gives Literal annotations a select and reference datalists to text fields", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "损失函数", exact: true }).click()
  const reduction = page.getByRole("combobox", { name: "reduction" })
  await expect(reduction).toBeVisible()
  await expect(reduction.locator("option")).toHaveText(["未设置", "mean", "sum"])
  await reduction.selectOption("sum")

  await page.getByRole("button", { name: "优化器", exact: true }).click()
  const modelParam = page.getByLabel("model · 必填")
  await expect(modelParam).toHaveValue("@model")
  const listId = await modelParam.getAttribute("list")
  expect(listId).toBeTruthy()
  const datalistValues = await page
    .locator(`datalist[id="${listId}"] option`)
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))
  expect(datalistValues).toContain("@model")
  expect(datalistValues).toContain("CALCE")

  // The Literal change survives a round trip through the YAML text.
  await page.getByRole("button", { name: "YAML", exact: true }).click()
  await page.getByRole("button", { name: "结构化" }).click()
  await page.getByRole("button", { name: "损失函数", exact: true }).click()
  await expect(reduction).toHaveValue("sum")
})

test("renders the route error boundary instead of a blank page", async ({ page }) => {
  // Failing the lazy route module simulates an unexpected render error.
  await page.route(/pages\/scheduler\./, (route) => route.abort("failed"))
  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "页面出现了一点问题" })).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole("button", { name: /重试/ })).toBeVisible()
  await expect(page.getByRole("link", { name: /返回数据页/ })).toBeVisible()
})
