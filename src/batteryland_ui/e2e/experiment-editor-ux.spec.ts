import { expect, type Route, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"

// UX coverage for the experiment editor (part B) and the recently added pages
// (part A): unsaved-changes guard, task switch, YAML/import errors, validation
// targeting, device fallback, the save-only flow, debounced searches and the
// malformed/null payload guards.

const splitId = "22222222-2222-4222-8222-222222222222"
const fedSplitId = "44444444-4444-4444-8444-444444444444"
const checkpointId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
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

const fedSplit = {
  id: fedSplitId,
  name: "CALCE 联邦",
  dataset: "CALCE",
  base_split_id: splitId,
  base_split_version: 3,
  content_hash: "h",
  method: "random",
  seed: 42,
  client_count: 4,
  ratio: null,
  alpha: null,
  revision: 1,
  counts: { clients: 4, members: 30, val: 6, test: 6 },
  payload: {
    dataset: "CALCE",
    clients: [
      { name: "client-1", files: ["a.csv", "b.csv"] },
      { name: "client-2", files: ["c.csv"] },
    ],
    val: ["v.csv"],
    test: ["t.csv"],
  },
  created_at: now,
  updated_at: now,
}

const bundle = {
  id: checkpointId,
  name: "CALCE 权重",
  description: "",
  origin: "run",
  source_experiment_id: "exp-src",
  created_at: now,
  component: { id: "c1", provider_commit: "x", scope: "model", type: "CPMLP", source_hash: null },
  model: { type: "CPMLP", params: { d_model: 64 } },
  files: [],
  experiments: [],
  weights_sha256: "w",
  size: 1,
}

const tasks = [
  { type: "batteryliferun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
  {
    type: "batterylifefinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "batterylifeevaluate",
    kind: "evaluate",
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
  {
    type: "batterylifefederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    federated: {
      strategies: [
        {
          name: "fedavg",
          description: "加权平均。",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "fedprox",
          description: "近端惩罚。",
          parameters: { type: "object", properties: { mu: { type: "number" } }, required: ["mu"] },
        },
      ],
    },
  },
]

const savedExperiment = {
  id: "exp-new",
  name: "CALCE 实验",
  state: "draft",
  revision: 1,
  version: 1,
  requested_device: null,
  resolved_device: null,
  actual_device: null,
  actual_gpu_uuid: null,
  experiment_id: "exp-new",
  config_text: "mate:\n  seed: 42\n",
  split_text: "{}",
  split_id: splitId,
  split_version: 3,
  federated_split_id: null,
  config_sha256: "a",
  split_sha256: "b",
  config: {},
  split: {},
  split_counts: { train: 30, val: 6, test: 6 },
  created_at: now,
  updated_at: now,
}

const editorOptions = {
  tasks,
  components: [],
  split,
  splitId,
  extraRoutes: async (route: Route, path: string, method: string) => {
    if (path === "/federated-splits") {
      await route.fulfill(envelope({ items: [fedSplit], total: 1, page: 1, page_size: 30 }))
      return true
    }
    if (path === `/federated-splits/${fedSplitId}`) {
      await route.fulfill(envelope(fedSplit))
      return true
    }
    if (path === "/federated-splits/preview") {
      await route.fulfill(
        envelope({
          dataset: "CALCE",
          method: "random",
          seed: 42,
          client_count: 4,
          ratio: null,
          alpha: null,
          clients: [],
          val_count: 6,
          test_count: 6,
        }),
      )
      return true
    }
    if (path === `/checkpoints/${checkpointId}`) {
      await route.fulfill(envelope(bundle))
      return true
    }
    if (path === "/checkpoints") {
      await route.fulfill(envelope({ items: [bundle], total: 1, page: 1, page_size: 200 }))
      return true
    }
    if (method === "GET" && path === "/validated-experiments") {
      await route.fulfill(envelope({ items: [], total: 0, page: 1, page_size: 20 }))
      return true
    }
    if (method === "POST" && path === "/validated-experiments") {
      await route.fulfill(envelope(savedExperiment, 201))
      return true
    }
    if (path === "/validated-experiments/exp-new") {
      await route.fulfill(envelope(savedExperiment))
      return true
    }
    if (path === "/validated-experiments/exp-new/status") {
      await route.fulfill(envelope({ state: "draft", revision: 1 }))
      return true
    }
    if (path === "/experiments/exp-new/artifacts") {
      await route.fulfill(envelope([]))
      return true
    }
    return false
  },
}

test("guards unsaved edits before leaving the page", async ({ page }) => {
  await mockEditor(page, editorOptions)
  await page.goto(`/experiments/new?split=${splitId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText("BatteryLifeRun")
  await yaml.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("# local change")

  // In-app navigation asks first; staying keeps the draft.
  await page.getByRole("link", { name: "实验", exact: true }).first().click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(page.getByText("当前配置还没有保存")).toBeVisible()
  await dialog.getByRole("button", { name: "继续编辑" }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/experiments\/new/)

  // Leaving explicitly discards the draft.
  await page.getByRole("link", { name: "实验", exact: true }).first().click()
  await page.getByRole("dialog").getByRole("button", { name: "放弃修改并离开" }).click()
  await expect(page).toHaveURL(/\/experiments$/)
})

test("asks before switching task type with edits and converts the draft", async ({ page }) => {
  await mockEditor(page, editorOptions)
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
      "mate:",
      "  seed: 7",
      "  device: auto",
      "task:",
      "  type: BatteryLifeRun",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: CALCE",
      "    batch_size: 4",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_model: 64",
    ].join("\n"),
  )
  await yaml.locator(".cm-line").filter({ hasText: "BatteryLifeRun" }).click()
  const taskChoice = page.getByRole("button", { name: /batterylifefinetune/i })
  await expect(taskChoice).toBeVisible()
  await taskChoice.click()

  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("模板会重建任务专用组件和任务参数")
  await dialog.getByRole("button", { name: "生成模板" }).click()
  await expect(dialog).toBeHidden()
  await expect(yaml).toContainText("batterylifefinetune")
  await expect(yaml).toContainText("seed: 7")
  await expect(yaml).toContainText("batch_size: 4")
  await expect(yaml).toContainText("d_model: 64")
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
})

test("surfaces YAML errors next to the editor and reports import errors", async ({ page }) => {
  await mockEditor(page, editorOptions)
  await page.goto(`/experiments/new?split=${splitId}`)

  const content = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await content.fill("model: [")

  const banner = page.getByRole("alert").filter({ hasText: "YAML 解析失败" })
  await expect(banner).toBeVisible()

  await content.fill(
    [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "task:",
      "  type: BatteryLifeRun",
      "mate:",
      "  seed: 42",
    ].join("\n"),
  )
  await expect(banner).toBeHidden()

  const fileInput = page.getByLabel("导入 YAML 配置")
  await fileInput.setInputFiles({
    name: "broken.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from("model: [", "utf-8"),
  })
  await expect(
    page.getByRole("alert").filter({ hasText: /must be sufficiently indented|end with a \]/ }),
  ).toBeVisible()

  await fileInput.setInputFiles({
    name: "ok.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from("mate:\n  seed: 9\ntask:\n  type: BatteryLifeRun\n", "utf-8"),
  })
  await expect(page.getByText("导入 ok.yaml？")).toBeVisible()
  await page.getByRole("button", { name: "应用", exact: true }).click()
  await expect(content).toContainText("seed: 9")
  await expect(content).toContainText(`id: ${splitId}`)
})

test("runs validation by itself and points federated limits at their fields", async ({ page }) => {
  const state = await mockEditor(page, {
    ...editorOptions,
    validations: [
      { valid: false, execution_supported: false, limitations: ["federated_rounds_invalid"] },
      { valid: true, execution_supported: true, limitations: [] },
    ],
  })
  await page.goto(`/experiments/new?task=federated&federated_split=${fedSplitId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  // Auto-validation runs without a click once the YAML envelope is complete.
  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("配置未通过校验")).toBeVisible()
  const line = page.getByRole("button", { name: "轮数必须是正整数。" })
  await expect(line).toBeVisible()

  await line.click()
  await expect(yaml).toBeFocused()

  // Editing YAML invalidates the old result and triggers another validation.
  await yaml.fill(
    [
      "batteryland:",
      "  name: CALCE 联邦 实验",
      `  federated_split: ${fedSplitId}`,
      "mate:",
      "  seed: 42",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 5",
      "    local_epochs: 1",
    ].join("\n"),
  )
  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(2)
  await expect(page.getByText("配置已通过校验")).toBeVisible()
})

test("points a checkpoint mismatch at the checkpoint binding", async ({ page }) => {
  await mockEditor(page, {
    ...editorOptions,
    validations: [
      {
        valid: false,
        execution_supported: false,
        limitations: ["checkpoint_model_mismatch"],
        checkpoint: null,
      },
    ],
  })
  await page.goto(`/experiments/new?task=finetune&split=${splitId}&checkpoint=${checkpointId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(page.getByText("配置未通过校验")).toBeVisible()
  const line = page.getByRole("button", { name: "权重与配置中的模型不匹配。" })
  await expect(line).toBeVisible()
  await line.click()
  await expect(yaml).toBeFocused()
  await expect(yaml).toContainText(`checkpoint: ${checkpointId}`)
})

test("keeps device-entry guidance available when the resource list fails", async ({ page }) => {
  await mockEditor(page, { ...editorOptions, resourcesFail: true })
  await page.goto(`/experiments/new?split=${splitId}`)

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText("device: auto")
  await expect(page.getByText(/GPU 列表暂不可用/)).toBeVisible()
  await expect(page.getByRole("combobox")).toHaveCount(0)
})

test("saves a valid draft and lands on the 待提交 detail page", async ({ page }) => {
  const state = await mockEditor(page, editorOptions)
  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByRole("textbox", { name: "YAML 配置编辑器" })).toContainText("name: CALCE 实验")

  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("配置已通过校验")).toBeVisible()
  await page.getByRole("button", { name: "保存草稿" }).click()

  await expect(page).toHaveURL(/\/experiments\/exp-new$/)
  await expect(page.getByText("待提交")).toBeVisible()
})

test("opens the editor from a federated split via 用于新建实验", async ({ page }) => {
  const state = await mockEditor(page, editorOptions)
  await page.goto("/data/federated")
  await page.getByRole("button", { name: "CALCE 联邦", exact: true }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.getByRole("dialog").getByRole("link", { name: "用于新建实验" }).click()

  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText(`federated_split: ${fedSplitId}`)
  await expect(yaml).toContainText("BatteryLifeFederated")
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("配置已通过校验")).toBeVisible()
})

test("debounces operation log search so it does not refetch per keystroke", async ({ page }) => {
  const queries: string[] = []
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/operation-logs/meta") {
      return route.fulfill(envelope({ categories: [{ value: "experiment", label: "实验" }] }))
    }
    if (path === "/operation-logs") {
      queries.push(new URL(route.request().url()).searchParams.get("q") ?? "")
      return route.fulfill(envelope({ items: [], total: 0, page: 1, page_size: 50 }))
    }
    return route.fulfill(envelope({}))
  })

  await page.goto("/system/operation-logs")
  await expect(page.getByText("暂无操作记录")).toBeVisible()

  await page.getByRole("textbox", { name: "搜索操作日志" }).pressSequentially("电池", { delay: 40 })
  await expect.poll(() => queries.some((q) => q === "电池")).toBe(true)
  const searches = queries.filter((q) => q !== "")
  expect(searches).toHaveLength(1)
})

test("renders analysis runs whose progress counters are still null", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/analysis-runs/meta") {
      return route.fulfill(
        envelope({
          kinds: [{ value: "domain_shift", label: "域差异分析" }],
          states: [{ value: "queued", label: "排队中" }],
        }),
      )
    }
    if (path === "/analysis-runs") {
      return route.fulfill(
        envelope({
          items: [
            {
              id: "run-null",
              title: "尚未开始的域差异分析",
              kind: "domain_shift",
              state: "queued",
              created_at: now,
              started_at: null,
              finished_at: null,
              progress_total: null,
              progress_done: null,
              progress_unit: null,
              summary: null,
            },
          ],
          total: 1,
          page: 1,
          page_size: 50,
        }),
      )
    }
    return route.fulfill(envelope({}))
  })

  await page.goto("/analysis/runs")
  await expect(page.getByRole("heading", { name: "分析记录" })).toBeVisible()
  await expect(page.getByRole("link", { name: "尚未开始的域差异分析" })).toBeVisible()
  await expect(page.getByText("—", { exact: true })).toBeVisible()
})

test("shows the queue empty state instead of crashing on a malformed payload", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/scheduler/jobs") return route.fulfill(envelope({}))
    if (path === "/scheduler") return route.fulfill(envelope({ enabled: true, reason: null }))
    if (path === "/scheduler/resources") return route.fulfill(envelope([]))
    return route.fulfill(envelope({}))
  })

  await page.goto("/scheduler")
  await expect(page.getByRole("heading", { name: "调度与资源" })).toBeVisible()
  await expect(page.getByText("当前没有任务")).toBeVisible()
  await expect(page.getByText("还没有节点资源记录")).toBeVisible()
})
