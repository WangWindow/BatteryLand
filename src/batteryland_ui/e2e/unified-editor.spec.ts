import { expect, type Page, test } from "@playwright/test"
import { mockEditor } from "./fixtures"

// YAML-only workbench coverage: contextual choices, safe task templates,
// catalog linting, and responsive inspector placement.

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
    type: "BatteryLifeEvaluate",
    kind: "evaluate",
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
]

const editor = (page: Page) => page.getByRole("textbox", { name: "YAML 配置编辑器" })

test("starts with one editable YAML source and split candidates even without query parameters", async ({
  page,
}) => {
  await mockEditor(page, { tasks, components, split, splitId })
  await page.goto("/experiments/new")

  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  await expect(editor(page)).toBeEditable()
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toBeVisible()
  await expect(page.getByRole("button", { name: "CALCE · v3" })).toBeVisible()
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect(page.getByLabel("实验名称")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "结构化" })).toHaveCount(0)
  await expect(editor(page)).toContainText("batteryland:")

  await page.getByRole("button", { name: "CALCE · v3" }).click()
  await expect(editor(page)).toContainText("id: 22222222-2222-4222-8222-222222222222")
  await expect(editor(page)).toContainText("version: 3")
  await expect(editor(page)).toContainText('dataset: "CALCE"')
})

test("task candidates convert a clean YAML draft into the selected native template", async ({ page }) => {
  await mockEditor(page, { tasks, components, split, splitId })
  await page.goto(`/experiments/new?split=${splitId}`)

  const yaml = editor(page)
  await expect(yaml).toContainText("BatteryLifeRun")
  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeRun" }).click()
  const taskCandidate = page.getByRole("button", { name: /BatteryLifeFinetune/ })
  await expect(taskCandidate).toBeVisible()
  await taskCandidate.click()

  await expect(yaml).toContainText("BatteryLifeFinetune")
  await expect(yaml).toContainText("BatteryLifeDatasetFactory")
  await expect(yaml).toContainText("BatteryLifeFinetune")
  await expect(page.getByText("任务结构")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
})

test("local lint marks unknown types, unresolved references, and missing parameters in YAML", async ({
  page,
}) => {
  await mockEditor(page, { tasks, components, split, splitId })
  let releaseCatalog!: () => void
  const catalogGate = new Promise<void>((resolve) => {
    releaseCatalog = resolve
  })
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/components" || path === "/training/tasks") await catalogGate
    await route.fallback()
  })
  await page.goto(`/experiments/new?split=${splitId}`)

  const yaml = editor(page)
  try {
    await yaml.fill(
      [
        "batteryland:",
        "  name: CALCE",
        "  split:",
        `    id: ${splitId}`,
        "    version: 3",
        "task:",
        "  type: BatteryLifeRun",
        "loss:",
        "  type: GhostY",
        "model:",
        "  type: CPMLP",
        "  params:",
        "    d_model: '@ghost'",
      ].join("\n"),
    )
  } finally {
    releaseCatalog()
  }

  await expect(yaml).toContainText("GhostY")
  await expect(yaml).toContainText("@ghost")
  await expect(page.locator(".cm-lintRange-warning")).toHaveCount(1)
  await expect(page.locator(".cm-lintRange-error")).toHaveCount(1)
  await expect(page.getByRole("button", { name: /GhostY/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /@ghost/ })).toBeVisible()

  await yaml.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "task:",
      "  type: BatteryLifeRun",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_model: 64",
    ].join("\n"),
  )
  await expect(page.locator(".cm-lintRange")).toHaveCount(0)
})

test("the inspector stacks below the editor at narrow widths", async ({ page }) => {
  await mockEditor(page, { tasks, components, split, splitId })
  await page.setViewportSize({ width: 700, height: 900 })
  await page.goto(`/experiments/new?split=${splitId}`)

  const editorBox = await editor(page).boundingBox()
  const inspectorBox = await page.getByRole("complementary", { name: "YAML 提示和检查" }).boundingBox()
  if (!editorBox || !inspectorBox) throw new Error("Editor or inspector is not laid out")
  expect(inspectorBox.y).toBeGreaterThan(editorBox.y)
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toBeVisible()
  await expect(editor(page)).toBeVisible()
})

test("renders the route error boundary instead of a blank page", async ({ page }) => {
  await page.route(/pages\/scheduler\./, (route) => route.abort("failed"))
  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "页面出现了一点问题" })).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole("button", { name: /重试/ })).toBeVisible()
  await expect(page.getByRole("link", { name: /返回数据页/ })).toBeVisible()
})
