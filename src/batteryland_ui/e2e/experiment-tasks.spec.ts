import { expect, type Page, type Route, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"

const splitId = "22222222-2222-4222-8222-222222222222"
const fedSplitId = "44444444-4444-4444-8444-444444444444"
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

const federatedSplit = {
  id: fedSplitId,
  name: "CALCE 联邦",
  dataset: "CALCE",
  counts: { clients: 4, members: 30, val: 6, test: 6 },
}

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  },
  {
    type: "LPFT",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {
      params: [
        { name: "lp_epochs", annotation: "int", required: true, configurable: true },
        { name: "ft_epochs", annotation: "int", required: true, configurable: true },
      ],
      required: ["lp_epochs", "ft_epochs"],
      accepts_extra_params: false,
    },
  },
  {
    type: "mytask",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { params: [], required: [], accepts_extra_params: false },
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {
      params: [
        { name: "strategy", required: true, configurable: true },
        { name: "rounds", annotation: "int", required: true, configurable: true },
      ],
      required: ["strategy", "rounds"],
      accepts_extra_params: false,
    },
  },
]

const fedRoutes = async (route: Route, path: string) => {
  if (path === "/federated-splits") {
    await route.fulfill(envelope({ items: [federatedSplit], total: 1, page: 1, page_size: 100 }))
    return true
  }
  return false
}

function yamlEditor(page: Page) {
  return page.getByRole("textbox", { name: "YAML 配置编辑器" })
}

test("choosing a task writes task.type only and leaves the document structure alone", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await yaml.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "mate:",
      "  seed: 7",
      "  experiment: calce",
      "  device: auto",
      "task:",
      "  type:",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: CALCE",
      "",
    ].join("\n"),
  )
  await yaml
    .locator(".cm-line")
    .filter({ hasText: /^\s*type:\s*$/ })
    .last()
    .click()
  await yaml.press("Control+Space")
  const candidate = page
    .locator(".cm-tooltip-autocomplete li")
    .filter({ hasText: "BatteryLifeFinetune" })
    .first()
  await expect(candidate).toBeVisible()
  await candidate.click()

  await expect(yaml).toContainText("type: BatteryLifeFinetune")
  await expect(yaml).not.toContainText("lp_epochs")
  await expect(yaml).not.toContainText("params:\n    strategy")
  await expect(yaml).toContainText("datafactory:\n  type: BatteryLifeDatasetFactory")
  await expect(yaml).toContainText("mate:\n  seed: 7")
})

test("missing task parameters become a diagnostic with an insert fix", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId, extraRoutes: fedRoutes })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await yaml.fill(
    [
      "batteryland:",
      "  name: 联邦实验",
      `  federated_split: ${fedSplitId}`,
      "mate:",
      "  seed: 42",
      "  experiment: fed",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  const marker = page.locator(".cm-lintRange-error").first()
  await marker.hover()
  await expect(page.getByText("BatteryLifeFederated 缺少 2 项必填参数")).toBeVisible()
  await expect(page.getByText("来自任务声明：strategy、rounds。只补键名，不猜参数值。")).toBeVisible()
  await page.locator(".cm-diagnosticAction").filter({ hasText: "插入 2 个必填项" }).click()
  await expect(yaml).toContainText(
    "task:\n  type: BatteryLifeFederated\n  params:\n    strategy:\n    rounds:",
  )
})

test("unknown task types stay editable and are only warned about", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await yaml.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "mate:",
      "  seed: 1",
      "  experiment: calce",
      "  device: auto",
      "task:",
      "  type: GhostTask",
      "",
    ].join("\n"),
  )
  await expect(yaml).toContainText("type: GhostTask")
  await expect(page.locator(".cm-lintRange-warning")).toHaveCount(1)
  await yaml.locator(".cm-lintRange-warning").hover()
  await expect(page.getByText(/未注册的任务类型 GhostTask/)).toBeVisible()
})

test("declaration failures offer a retry line and never inject a local task list", async ({ page }) => {
  const failures = { tasks: true }
  await mockEditor(page, { tasks, components: [], split, splitId, declarationFailures: failures })
  await page.goto("/experiments/new")
  await expect(page.getByText("训练声明暂不可用")).toBeVisible()
  await expect(yamlEditor(page)).toHaveCount(0)
  await expect(page.getByText("BatteryLifeFinetune")).toHaveCount(0)

  failures.tasks = false
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(yamlEditor(page)).toBeEditable()
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("BatteryLifeRun")
})
