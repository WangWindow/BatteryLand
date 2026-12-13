import { expect, test } from "@playwright/test"
import { mockEditor } from "./fixtures"
import {
  applyCodeAction,
  editorContent,
  editorLines,
  editorValue,
  expectHoverText,
  hoverRange,
  pickSuggestion,
  setYaml,
  suggestions,
  yamlEditor,
} from "./monaco"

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
    schema: { type: "object", properties: {}, required: [], accepts_extra_params: false },
    envelope: {
      title: "BatteryLand 实验信封",
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "实验名称。" },
        federated: {
          title: "服务端房间设置",
          type: "object",
          required: ["strategy", "rounds", "local_epochs", "expected_clients"],
          additionalProperties: false,
          properties: {
            strategy: {
              type: "object",
              required: ["name", "parameters"],
              properties: {
                name: { type: "string", description: "聚合策略名称。" },
                parameters: { type: "object", description: "聚合策略参数。" },
              },
            },
            rounds: { type: "integer", minimum: 1, description: "联邦轮数。" },
            local_epochs: { type: "integer", minimum: 1, description: "每轮本地训练轮数。" },
            expected_clients: { type: "integer", minimum: 2, description: "需要加入的客户端数量。" },
          },
        },
      },
    },
  },
]

test("choosing a task writes task.type only and leaves the document structure alone", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await setYaml(
    page,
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
  await editorLines(page)
    .filter({ hasText: /^\s*type:\s*$/ })
    .last()
    .click()
  await page.keyboard.press("Control+Space")
  await pickSuggestion(page, "BatteryLifeFinetune")

  await expect(editorContent(page)).toContainText("type: BatteryLifeFinetune")
  await expect(editorContent(page)).not.toContainText("lp_epochs")
  await expect(editorContent(page)).not.toContainText("strategy")
  await expect(editorLines(page).filter({ hasText: /^\s*type:\s+BatteryLifeDatasetFactory/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*seed:\s+7/ })).toHaveCount(1)
})

test("federated room settings are inserted as empty keys and task params are rejected", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await setYaml(
    page,
    [
      "batteryland:",
      "  name: 联邦实验",
      "mate:",
      "  seed: 42",
      "  experiment: fed",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 2",
      "    local_epochs: 1",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  const marker = page.locator(".squiggly-error").first()
  await expect(marker).toBeVisible()
  await hoverRange(page, marker)
  await expectHoverText(page, "联邦任务需要在 batteryland.federated 里写服务端房间设置。")
  await editorLines(page)
    .filter({ hasText: /^batteryland:/ })
    .first()
    .click()
  await applyCodeAction(page, "插入 4 个设置项")
  await expect(editorContent(page)).toContainText("federated:")
  const value = await editorValue(page)
  expect(value).toContain(
    "  federated:\n    strategy:\n    rounds:\n    local_epochs:\n    expected_clients:",
  )

  // The federated task itself carries no parameters, so the existing block is
  // reported and left untouched.
  await expect(editorContent(page)).toContainText("params:")
  await expect(page.getByText(/本地检查 \d+ 项/)).toBeVisible()
})

test("unknown task types stay editable and are only warned about", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.goto("/experiments/new")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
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
      "  experiment: calce",
      "  device: auto",
      "task:",
      "  type: GhostTask",
      "",
    ].join("\n"),
  )
  await expect(editorContent(page)).toContainText("type: GhostTask")
  await expect(page.locator(".squiggly-warning")).toHaveCount(1)
  await hoverRange(page, page.locator(".squiggly-warning").first())
  await expectHoverText(page, /未注册的任务类型 GhostTask/)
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
  await expect(suggestions(page)).toContainText("BatteryLifeRun")
})
