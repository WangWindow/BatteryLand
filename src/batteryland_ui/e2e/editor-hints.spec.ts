import { expect, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"

const splitId = "22222222-2222-4222-8222-222222222222"
const fedSplitId = "44444444-4444-4444-8444-444444444444"

const split = {
  id: splitId,
  name: "CALCE",
  version: 3,
  execution_ready: true,
  counts: { train: 30, val: 6, test: 6 },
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
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    federated: {
      runner: "federated",
      strategies: [
        {
          name: "fedavg",
          description: "按样本数加权平均。",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    },
  },
]

async function overrideSplitList(page: Parameters<typeof mockEditor>[0], items: unknown[]) {
  await page.route("**/api/v1/splits**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace("/api/v1", "")
    if (path === "/splits") {
      const pageNumber = Number(url.searchParams.get("page") ?? "1")
      const pageSize = Number(url.searchParams.get("page_size") ?? "100")
      return route.fulfill(
        envelope({
          items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
          total: items.length,
          page: pageNumber,
          page_size: pageSize,
        }),
      )
    }
    return route.fallback()
  })
}

test("keeps actions sticky and shows block reasons beside the YAML outline", async ({ page }) => {
  await mockEditor(page, { tasks, components: [], split, splitId })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto("/experiments/new")

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  const actions = page.getByTestId("editor-actions")
  await expect(yaml).toBeEditable()
  await expect(page.getByText("校验不可用：请在 batteryland.name 填写实验名称")).toBeVisible()
  await expect(page.getByText("保存不可用：请在 batteryland.name 填写实验名称")).toBeVisible()
  await expect(page.getByRole("status")).toContainText("校验状态：已修改待校验")
  expect(await actions.evaluate((element) => getComputedStyle(element).position)).toBe("sticky")

  await page.getByRole("button", { name: "mate", exact: true }).click()
  await expect(yaml).toBeFocused()
  await page.evaluate(() => window.scrollTo(0, 320))
  await expect(actions).toBeInViewport()
})

test("searches the full split list instead of hiding entries after the first eight", async ({ page }) => {
  const items = Array.from({ length: 105 }, (_, index) => ({
    ...split,
    id: `split-${index + 1}`,
    name: `CALCE ${index + 1}`,
    version: index + 1,
  }))
  await mockEditor(page, { tasks, components: [], split, splitId })
  await overrideSplitList(page, items)
  await page.goto("/experiments/new")

  await expect(page.getByText("点选后会把 ID、版本和数据集名称写入 YAML。共 105 项。")).toBeVisible()
  await expect(page.getByRole("button", { name: "CALCE 105 · v105" })).toBeVisible()
  const search = page.getByRole("searchbox", { name: "搜索数据划分" })
  await search.fill("CALCE 105")
  await expect(page.getByText("显示 1 / 105 项")).toBeVisible()
  await expect(page.getByRole("button", { name: "CALCE 105 · v105" })).toBeVisible()
  await expect(page.getByRole("button", { name: "CALCE 1 · v1" })).toHaveCount(0)
})

test("searches every federated split in the YAML inspector", async ({ page }) => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    ...federatedSplit,
    id: `fed-${index + 1}`,
    name: `联邦划分 ${index + 1}`,
  }))
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    extraRoutes: async (route, path) => {
      if (path === "/federated-splits") {
        await route.fulfill(envelope({ items, total: items.length, page: 1, page_size: 100 }))
        return true
      }
      return false
    },
  })
  await page.goto("/experiments/new?task=federated&federated_split=fed-1")

  await page
    .getByRole("textbox", { name: "YAML 配置编辑器" })
    .locator(".cm-line")
    .filter({ hasText: "federated_split" })
    .click()
  await expect(page.getByText("共 12 项。")).toBeVisible()
  await expect(page.getByRole("button", { name: "联邦划分 12", exact: true })).toBeVisible()
  await page.getByRole("searchbox", { name: "搜索联邦划分" }).fill("联邦划分 12")
  await expect(page.getByText("显示 1 / 12 项")).toBeVisible()
  await expect(page.getByRole("button", { name: "联邦划分 1", exact: true })).toHaveCount(0)
})

test("shows all schema completions beyond twenty and keeps them searchable", async ({ page }) => {
  const params = Array.from({ length: 25 }, (_, index) => ({
    name: `parameter_${index + 1}`,
    annotation: "int",
    required: false,
    configurable: true,
  }))
  const model = {
    id: "model-cpmlp",
    scope: "model",
    type: "CPMLP",
    provider_commit: "pinned",
    source_hash: null,
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params },
  }
  await mockEditor(page, { tasks, components: [model], split, splitId })
  await page.goto(`/experiments/new?split=${splitId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText("BatteryLifeRun")
  await yaml.fill(
    [
      "batteryland:",
      "  name: CALCE 实验",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "task:",
      "  type: BatteryLifeRun",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    parameter_",
    ].join("\n"),
  )
  await yaml.press("Control+End")

  await expect(page.getByText("此处可选")).toBeVisible()
  await expect(page.getByText("共 25 项")).toBeVisible()
  await expect(page.getByRole("button", { name: "parameter_25" })).toBeVisible()
  await page.getByRole("searchbox", { name: "搜索此处候选项" }).fill("parameter_25")
  await expect(page.getByText("显示 1 / 25 项")).toBeVisible()
  await expect(page.getByRole("button", { name: "parameter_25" })).toBeVisible()
  await expect(page.getByRole("button", { name: "parameter_1" })).toHaveCount(0)
})

test("reports federated numeric mistakes inline while retaining YAML as the editor", async ({ page }) => {
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    extraRoutes: async (route, path) => {
      if (path === "/federated-splits") {
        await route.fulfill(envelope({ items: [federatedSplit], total: 1, page: 1, page_size: 100 }))
        return true
      }
      if (path === `/federated-splits/${fedSplitId}`) {
        await route.fulfill(envelope(federatedSplit))
        return true
      }
      return false
    },
  })
  await page.goto(`/experiments/new?task=federated&federated_split=${fedSplitId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText("BatteryLifeFederated")
  await yaml.fill(
    [
      "batteryland:",
      "  name: 联邦实验",
      `  federated_split: ${fedSplitId}`,
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 0",
      "    local_epochs: 1.5",
    ].join("\n"),
  )

  await expect(page.getByRole("button", { name: "轮数需要是正整数。", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "本地轮数需要是正整数。", exact: true })).toBeVisible()
  await expect(page.locator(".cm-lintRange-error")).toHaveCount(2)
  await expect(yaml).toBeEditable()
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect(page.getByText("本地检查发现 2 处问题，保存前建议处理。")).toBeVisible()
})

test("searches all checkpoint pages and reports the available total", async ({ page }) => {
  const checkpoints = Array.from({ length: 205 }, (_, index) => ({
    id: `checkpoint-${index + 1}`,
    name: `源模型 ${index + 1}`,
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
  }))
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    extraRoutes: async (route, path) => {
      if (path === "/checkpoints") {
        const url = new URL(route.request().url())
        const pageNumber = Number(url.searchParams.get("page") ?? "1")
        const pageSize = Number(url.searchParams.get("page_size") ?? "200")
        await route.fulfill(
          envelope({
            items: checkpoints.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
            total: checkpoints.length,
            page: pageNumber,
            page_size: pageSize,
          }),
        )
        return true
      }
      return false
    },
  })
  await page.goto(`/experiments/new?task=finetune&split=${splitId}`)
  await page.getByRole("button", { name: "选择源模型" }).click()

  const dialog = page.getByRole("dialog", { name: "选择源模型" })
  await expect(dialog.getByText("显示 205 / 205 项")).toBeVisible()
  const search = dialog.getByRole("textbox", { name: "搜索权重" })
  await search.fill("源模型 205")
  await expect(dialog.getByText("显示 1 / 205 项")).toBeVisible()
  await expect(dialog.getByRole("button", { name: /源模型 205/ })).toBeVisible()
})
