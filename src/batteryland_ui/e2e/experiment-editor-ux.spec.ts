import { expect, type Page, type Route, test } from "@playwright/test"

// UX coverage for the experiment editor (part B) and the recently added pages
// (part A): unsaved-changes guard, task switch, YAML/import errors, validation
// targeting, device fallback, the save-only flow, debounced searches and the
// malformed/null payload guards.

const splitId = "22222222-2222-4222-8222-222222222222"
const fedSplitId = "44444444-4444-4444-8444-444444444444"
const checkpointId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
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

type MockOptions = {
  /** Response queue for POST /training/validation; last item repeats. */
  validations?: Array<Record<string, unknown>>
  resourcesFail?: boolean
  validateBodies?: Record<string, unknown>[]
}

async function mockEditor(page: Page, options: MockOptions = {}) {
  const state = { validations: options.validations ?? [], validateBodies: options.validateBodies ?? [] }
  const defaultValidation = {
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
  }
  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const method = request.method()
    if (path === "/training/tasks") return route.fulfill(envelope(tasks))
    if (path === "/components") return route.fulfill(envelope([]))
    if (path === "/scheduler/resources") {
      if (options.resourcesFail) return route.fulfill({ status: 500, body: "boom" })
      return route.fulfill(envelope([]))
    }
    if (path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    if (path === `/splits/${splitId}`) return route.fulfill(envelope(split))
    if (path === "/federated-splits") {
      return route.fulfill(envelope({ items: [fedSplit], total: 1, page: 1, page_size: 30 }))
    }
    if (path === `/federated-splits/${fedSplitId}`) return route.fulfill(envelope(fedSplit))
    if (path === "/federated-splits/preview") {
      return route.fulfill(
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
    }
    if (path === `/checkpoints/${checkpointId}`) return route.fulfill(envelope(bundle))
    if (path === "/checkpoints") {
      return route.fulfill(envelope({ items: [bundle], total: 1, page: 1, page_size: 200 }))
    }
    if (method === "POST" && path === "/training/validation") {
      state.validateBodies.push(request.postDataJSON() as Record<string, unknown>)
      const response =
        state.validations.length > 1 ? state.validations.shift() : (state.validations[0] ?? defaultValidation)
      return route.fulfill(envelope({ ...defaultValidation, ...response }))
    }
    if (method === "POST" && path === "/validated-experiments") {
      return route.fulfill(envelope(savedExperiment, 201))
    }
    if (path === "/validated-experiments/exp-new") return route.fulfill(envelope(savedExperiment))
    if (path === "/validated-experiments/exp-new/status") {
      return route.fulfill(envelope({ state: "draft", revision: 1 }))
    }
    if (path === "/experiments/exp-new/artifacts") return route.fulfill(envelope([]))
    return route.fulfill(envelope({}))
  })
  return state
}

test("guards unsaved edits before leaving the page", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  // Make the draft dirty by editing a config value in 运行设置.
  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  const seed = page.getByLabel("随机种子")
  await seed.fill("7")
  await expect(seed).toHaveValue("7")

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
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  await page.getByLabel("随机种子").fill("7")
  await page.getByRole("button", { name: "任务", exact: true }).click()
  await page.getByRole("combobox", { name: "任务类型" }).selectOption({ value: "finetune" })

  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(page.getByText("任务级参数会重置")).toBeVisible()
  await dialog.getByRole("button", { name: "切换为微调" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("combobox", { name: "任务类型" })).toHaveValue("finetune")
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
})

test("surfaces YAML errors next to the editor and reports import errors", async ({ page }) => {
  await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "YAML", exact: true }).click()
  const content = page.locator(".cm-content").first()
  await content.click()
  await content.fill("model: [")

  const banner = page.getByRole("alert").filter({ hasText: "YAML 解析失败" })
  await expect(banner).toBeVisible()

  await content.click()
  await content.fill("mate:\n  seed: 42\nmodel:\n  type: CPMLP\n")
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
    buffer: Buffer.from("mate:\n  seed: 9\n", "utf-8"),
  })
  await expect(page.getByText("导入 ok.yaml？")).toBeVisible()
  await page.getByRole("button", { name: "应用", exact: true }).click()
  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  await expect(page.getByLabel("随机种子")).toHaveValue("9")
})

test("runs validation by itself and points federated limits at their fields", async ({ page }) => {
  const state = await mockEditor(page, {
    validations: [
      { valid: false, execution_supported: false, limitations: ["federated_rounds_invalid"] },
      { valid: true, execution_supported: true, limitations: [] },
    ],
  })
  await page.goto(`/experiments/new?task=federated&federated_split=${fedSplitId}`)

  // Auto-validation runs without a click once name, split and config are ready.
  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("配置未通过校验")).toBeVisible()
  const line = page.getByRole("button", { name: "轮数必须是正整数。" })
  await expect(line).toBeVisible()

  // The 任务 section owns the federated fields; open it to see the marked field.
  await page.getByRole("button", { name: "任务", exact: true }).click()
  await expect(page.locator('[data-editor-target="rounds"]')).toHaveClass(/ring-destructive\/30/)

  // The limitation line jumps to the field, even from another section.
  await page.getByRole("button", { name: "数据", exact: true }).click()
  await line.click()
  const rounds = page.getByRole("textbox", { name: "轮数", exact: true })
  await expect(rounds).toBeFocused()

  // Editing makes the previous result stale on its own; the fix revalidates.
  await rounds.fill("5")
  await expect(page.getByText("修改前的校验未通过")).toBeVisible()
  await expect(page.getByText("配置已通过校验")).toBeVisible()
})

test("points a checkpoint mismatch at the checkpoint binding", async ({ page }) => {
  await mockEditor(page, {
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

  await page.getByRole("button", { name: "任务", exact: true }).click()
  await expect(page.getByText("配置未通过校验")).toBeVisible()
  const line = page.getByRole("button", { name: "权重与配置中的模型不匹配。" })
  await expect(line).toBeVisible()
  await expect(page.locator('[data-editor-target="checkpoint"]')).toHaveClass(/ring-destructive\/30/)
  await line.click()
  await expect(page.getByRole("button", { name: /源模型：CALCE 权重/ })).toBeFocused()
})

test("keeps the device selector usable when the resource list fails", async ({ page }) => {
  await mockEditor(page, { resourcesFail: true })
  await page.goto(`/experiments/new?split=${splitId}`)

  await page.getByRole("button", { name: "运行设置", exact: true }).click()
  const device = page.getByRole("combobox", { name: "计算设备" })
  await expect(device).toBeVisible()
  await expect(device.locator("option")).toHaveText(["自动选择"])
  await expect(page.getByText("无法读取 GPU 列表")).toBeVisible()
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible()
})

test("saves a valid draft and lands on the 待提交 detail page", async ({ page }) => {
  const state = await mockEditor(page)
  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByLabel("实验名称")).toHaveValue("CALCE 实验")

  await expect.poll(() => state.validateBodies.length).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("配置已通过校验")).toBeVisible()
  await page.getByRole("button", { name: "保存草稿" }).click()

  await expect(page).toHaveURL(/\/experiments\/exp-new$/)
  await expect(page.getByText("待提交")).toBeVisible()
})

test("opens the editor from a federated split via 用于新建实验", async ({ page }) => {
  const state = await mockEditor(page)
  await page.goto("/data/federated")
  await page.getByRole("button", { name: "CALCE 联邦", exact: true }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.getByRole("dialog").getByRole("link", { name: "用于新建实验" }).click()

  await page.getByRole("button", { name: "任务", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "任务类型" })).toHaveValue("federated")
  await expect(page.getByRole("combobox", { name: "算法" })).toHaveValue("fedavg")
  await page.getByRole("button", { name: "数据", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "联邦划分" })).toHaveValue(fedSplitId)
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
  await expect(page.getByRole("heading", { name: "任务与资源" })).toBeVisible()
  await expect(page.getByText("当前没有任务")).toBeVisible()
  await expect(page.getByText("还没有节点资源记录")).toBeVisible()
})
