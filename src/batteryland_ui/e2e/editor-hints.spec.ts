import { expect, type Route, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"
import {
  candidatesPanel,
  editorContent,
  editorLines,
  editorValue,
  expectHoverText,
  hoverRange,
  setYaml,
  suggestionRows,
  suggestions,
} from "./monaco"

const splitId = "22222222-2222-4222-8222-222222222222"
const checkpointId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

const split = {
  id: splitId,
  name: "CALCE",
  version: 3,
  execution_ready: true,
  counts: { train: 30, val: 6, test: 6 },
}

const tasks = [
  { type: "BatteryLifeRun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
]

const checkpoint = {
  id: checkpointId,
  name: "CALCE 权重",
  description: "",
  origin: "run",
  source_experiment_id: "exp-source",
  created_at: "2026-12-05T10:00:00Z",
  component: {
    id: "model-cpmlp",
    provider_commit: "pinned",
    scope: "model",
    type: "CPMLP",
    source_hash: null,
  },
  model: { type: "CPMLP", params: {} },
  files: [],
  experiments: [],
  weights_sha256: "hash",
  size: 1,
}

const yaml = (page: Parameters<typeof mockEditor>[0]) =>
  page.getByRole("textbox", { name: "YAML 配置编辑器" })

test("waits for the three declarations and opens the task completion on the skeleton", async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await mockEditor(page, { tasks, components: [], split, splitId, declarationGate: gate })

  await page.goto("/experiments/new")
  await expect(page.getByRole("status").filter({ hasText: "正在读取训练配置…" })).toBeVisible()
  await expect(yaml(page)).toHaveCount(0)
  release()

  await expect(yaml(page)).toBeEditable()
  await expect(editorContent(page)).toContainText("batteryland:")
  await expect(editorContent(page)).toContainText('name: ""')
  await expect(editorLines(page).filter({ hasText: /^\s*split:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*id:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*version:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*mate:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*experiment:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /device:\s+auto/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*type:\s*$/ })).toHaveCount(1)
  await expect(editorContent(page)).not.toContainText("model:")
  await expect(suggestions(page)).toBeVisible()
  await expect(suggestions(page)).toContainText("BatteryLifeRun")
  await expect(page.getByText("保存不可用：请先选择任务类型")).toBeVisible()
})

test("clicking a line shows what can be filled and inserts the candidate", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const content = yaml(page)
  await content.waitFor()
  const startingText = [
    "batteryland:",
    '  name: ""',
    "  split:",
    "    id:",
    "    version:",
    "mate:",
    "  seed:",
    "  experiment:",
    "  device: auto",
    "task:",
    "  type:",
    "",
  ].join("\n")
  await setYaml(page, startingText)
  await page.keyboard.press("Escape")
  await editorLines(page)
    .filter({ hasText: /^\s*type:\s*$/ })
    .first()
    .click()
  await page.keyboard.press("End")

  const panel = candidatesPanel(page)
  await expect(panel).toBeVisible()
  await expect(panel.getByRole("button", { name: /BatteryLifeRun/ })).toBeVisible()
  await expect(panel.getByRole("button", { name: /BatteryLifeFinetune/ })).toBeVisible()
  await panel.getByRole("button", { name: /BatteryLifeRun/ }).click()

  expect(await editorValue(page)).toBe(startingText.replace("  type:\n", "  type: BatteryLifeRun\n"))
})

test("shows one retry line and no editable document when a declaration request fails", async ({ page }) => {
  const failures = { tasks: true }
  await mockEditor(page, { tasks, components: [], split, splitId, declarationFailures: failures })

  await page.goto("/experiments/new")
  await expect(page.getByText("训练声明暂不可用")).toBeVisible()
  await expect(yaml(page)).toHaveCount(0)
  await expect(page.getByText("BatteryLifeRun")).toHaveCount(0)

  failures.tasks = false
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(yaml(page)).toBeEditable()
  await expect(suggestions(page)).toContainText("BatteryLifeRun")
})

test("binds a split from completion without renaming the experiment or creating datafactory", async ({
  page,
}) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new?split=")
  const content = yaml(page)
  await content.waitFor()
  await setYaml(
    page,
    [
      "batteryland:",
      '  name: "CALCE 基线"',
      "  split:",
      "    id:",
      "    version:",
      "mate:",
      "  seed: 42",
      "  experiment: calce",
      "  device: auto",
      "task:",
      "  type: BatteryLifeRun",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: old # keep",
      "    batch_size: 16",
      "",
    ].join("\n"),
  )
  await editorLines(page)
    .filter({ hasText: /^\s*split:\s*$/ })
    .first()
    .click()
  await page.keyboard.press("Control+Space")
  const candidate = suggestionRows(page).filter({ hasText: "CALCE" }).first()
  await expect(candidate).toBeVisible()
  await expect(candidate).toContainText("id/version + dataset")
  await candidate.click()

  await expect(editorContent(page)).toContainText(`id: ${splitId}`)
  await expect(editorContent(page)).toContainText("version: 3")
  await expect(editorContent(page)).toContainText("dataset: CALCE # keep")
  await expect(editorContent(page)).toContainText('name: "CALCE 基线"')
})

test("offers auto and resource GPUs for mate.device and rejects cpu locally", async ({ page }) => {
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    resources: [
      {
        id: "node-1",
        last_seen_at: "2026-12-05T10:00:00Z",
        resources: {
          cpu_percent: 1,
          memory_total: 1,
          memory_available: 1,
          gpus: [{ cuda_index: 0 }],
          reason: null,
        },
      },
    ],
  })
  await page.goto("/experiments/new")
  const content = yaml(page)
  await content.waitFor()
  await setYaml(
    page,
    [
      "batteryland:",
      '  name: ""',
      "mate:",
      "  seed:",
      "  experiment:",
      "  device:",
      "task:",
      "  type:",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  await editorLines(page)
    .filter({ hasText: /device:/ })
    .first()
    .click()
  await page.keyboard.press("End")
  await page.keyboard.press("Control+Space")
  const options = suggestionRows(page)
  await expect(options.filter({ hasText: "auto" })).toBeVisible()
  await expect(options.filter({ hasText: "cuda:0" })).toBeVisible()
  await expect(options.filter({ hasText: "cpu" })).toHaveCount(0)

  await setYaml(
    page,
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "  device: cpu",
      "task:",
      "  type: BatteryLifeRun",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  const marker = page.locator(".squiggly-error").first()
  await expect(marker).toBeVisible()
  await hoverRange(page, marker)
  await expectHoverText(page, /mate.device 不能填 cpu/)
})

test("writing a checkpoint leaves the model section untouched", async ({ page }) => {
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    extraRoutes: async (route: Route, path: string) => {
      if (path === "/checkpoints" || path.startsWith("/checkpoints?")) {
        await route.fulfill(envelope({ items: [checkpoint], total: 1, page: 1, page_size: 100 }))
        return true
      }
      return false
    },
  })
  await page.goto("/experiments/new")
  const content = yaml(page)
  await content.waitFor()
  await setYaml(
    page,
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "  checkpoint:",
      "mate:",
      "  seed: 1",
      "  experiment: x",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFinetune",
      "model:",
      "  type: CPMLP",
      "  name: model",
      "  params:",
      "    d_ff: 256",
      "",
    ].join("\n"),
  )
  await editorLines(page)
    .filter({ hasText: /checkpoint:/ })
    .first()
    .click()
  await page.keyboard.press("End")
  await page.keyboard.press("Control+Space")
  const candidate = suggestionRows(page).filter({ hasText: checkpointId }).first()
  await expect(candidate).toBeVisible()
  await expect(candidate).toContainText("只写 checkpoint")
  await candidate.click()

  await expect(editorContent(page)).toContainText(`checkpoint: ${checkpointId}`)
  await expect(editorLines(page).filter({ hasText: /^\s*type:\s+CPMLP/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*name:\s+model/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*d_ff:\s+256/ })).toHaveCount(1)
})
