import { expect, test } from "@playwright/test"
import { success } from "./fixtures"

const now = "2026-12-10T10:00:00Z"
const sourceId = "11111111-1111-4111-8111-111111111111"
const readySplitId = "22222222-2222-4222-8222-222222222222"
const unreadySplitId = "33333333-3333-4333-8333-333333333333"

const source = {
  id: sourceId,
  name: "CALCE",
  root_alias: "data",
  group_prefix: "CALCE",
  revision: 1,
  battery_count: 13,
  available_battery_count: 13,
  dataset_count: 1,
  availability: "available",
  created_at: now,
}

const root = {
  root_alias: "data",
  path: "/srv/batterylife",
  availability: "available",
  descriptor: { present: false, datasets: [], issues: [] },
}

const readySplit = {
  id: readySplitId,
  name: "循环寿命基准集",
  sources: [{ source_id: sourceId, source_revision: 1, root_alias: "data" }],
  origin: "created",
  source_ref: null,
  read_only: false,
  execution_ready: true,
  resolution: { matched: 13, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 3,
  counts: { train: 9, val: 2, test: 2 },
  payload: null,
  statistics: null,
  created_at: now,
}

const unreadySplit = {
  ...readySplit,
  id: unreadySplitId,
  name: "待补齐分组数据",
  execution_ready: false,
  version: 1,
  counts: { train: 9, val: 0, test: 0 },
}

function baseRoutes(page: import("@playwright/test").Page) {
  return page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === "/data-sources") {
      return success(route, { items: [source], total: 1, page: 1, page_size: 200 })
    }
    if (request.method() === "GET" && path === "/catalog/status") {
      return success(route, {
        state: "ready",
        generation: 1,
        file_count: 13,
        source_count: 1,
        started_at: now,
        completed_at: now,
        error: null,
      })
    }
    if (request.method() === "GET" && path === "/dataset-roots") {
      return success(route, [root])
    }
    return route.fallback()
  })
}

test("first-run journey stays visible over builtin splits and creates from the header", async ({ page }) => {
  await baseRoutes(page)
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, { items: [{ ...readySplit, origin: "builtin" }], total: 1, page: 1, page_size: 100 }),
  )
  await page.goto("/data")

  await expect(page.getByRole("region", { name: "开始使用" })).toBeVisible()
  await expect(page.getByText("数据目录已配置")).toBeVisible()
  await expect(page.getByText("选择电池并设置训练、验证和测试分组。")).toBeVisible()
  await expect(page.getByRole("link", { name: "新建数据集" }).first()).toBeVisible()

  await page.getByRole("link", { name: "新建数据集" }).first().click()
  await expect(page).toHaveURL(/create=1/)
  await expect(page.getByRole("heading", { name: "新建数据集" })).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "选择整个 CALCE" })).toBeVisible()
})

test("first-run journey links the configuration guide when no root is usable", async ({ page }) => {
  await baseRoutes(page)
  await page.route("**/api/v1/dataset-roots", (route) => success(route, []))
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 100 }),
  )
  await page.route("**/api/v1/data-sources**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 200 }),
  )
  await page.route("**/api/v1/catalog/status", (route) =>
    success(route, {
      state: "ready",
      generation: 1,
      file_count: 0,
      source_count: 0,
      started_at: null,
      completed_at: null,
      error: null,
    }),
  )
  await page.goto("/data")

  await expect(page.getByText("数据目录暂不可用")).toBeVisible()
  await expect(page.getByRole("link", { name: "查看配置说明" })).toHaveAttribute("href", "/guide/start")
})

test("dataset rows start experiments or explain why they cannot", async ({ page }) => {
  await baseRoutes(page)
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, { items: [readySplit, unreadySplit], total: 2, page: 1, page_size: 100 }),
  )
  await page.goto("/data?view=datasets")

  const readyRow = page.getByRole("row").filter({ hasText: readySplit.name })
  await expect(readyRow.getByRole("link", { name: "新建实验" })).toHaveAttribute(
    "href",
    `/experiments/new?split=${readySplitId}`,
  )

  const unreadyRow = page.getByRole("row").filter({ hasText: unreadySplit.name })
  const action = unreadyRow.getByRole("button", { name: "新建实验" })
  await expect(action).toBeDisabled()
  await expect(action).toHaveAttribute("title", "数据集未就绪，不能用于训练。")
  await expect(unreadyRow.getByText("数据集未就绪，不能用于训练。")).toBeVisible()
})

test("experiment list separates a true empty list from a search with no match", async ({ page }) => {
  await page.route("**/api/v1/validated-experiments**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 30 }),
  )
  await page.goto("/experiments")

  await expect(page.getByText("还没有实验")).toBeVisible()
  await expect(page.getByText("创建一个实验，训练后会出现在这里。")).toBeVisible()

  await page.getByRole("textbox", { name: "搜索实验" }).fill("missing")
  await expect(page.getByText("没有匹配的实验")).toBeVisible()
  await page.getByRole("button", { name: "清除搜索和筛选" }).click()
  await expect(page.getByRole("textbox", { name: "搜索实验" })).toHaveValue("")
  await expect(page.getByText("还没有实验")).toBeVisible()
})

test("weights rows offer fine-tune and explain a disabled evaluation", async ({ page }) => {
  const checkpoints = [
    {
      id: "checkpoint-complete",
      name: "完整 scaler 权重",
      description: "",
      origin: "upload",
      source_experiment_id: null,
      created_at: now,
      component: null,
      model: { type: "CPMLP", params: {} },
      files: [
        { role: "weights", name: "model.safetensors", sha256: "w", size: 10 },
        { role: "label_scaler", name: "label_scaler", sha256: "l", size: 1 },
        { role: "life_class_scaler", name: "life_class_scaler", sha256: "c", size: 1 },
      ],
      experiments: [],
      weights_sha256: "w",
      size: 10,
    },
    {
      id: "checkpoint-partial",
      name: "缺少 scaler 权重",
      description: "",
      origin: "upload",
      source_experiment_id: null,
      created_at: now,
      component: null,
      model: { type: "CPMLP", params: {} },
      files: [{ role: "weights", name: "partial.safetensors", sha256: "p", size: 8 }],
      experiments: [],
      weights_sha256: "p",
      size: 8,
    },
  ]
  await page.route("**/api/v1/checkpoints?**", (route) =>
    success(route, { items: checkpoints, total: 2, page: 1, page_size: 30 }),
  )
  await page.route("**/api/v1/components", (route) => success(route, []))
  await page.route("**/api/v1/experiments?**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 200 }),
  )
  // The editor is a separate lane; only its landing request needs to resolve here.
  await page.route("**/api/v1/training/tasks", (route) => success(route, []))
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 100 }),
  )
  await page.route("**/api/v1/scheduler/resources", (route) => success(route, []))
  await page.route("**/api/v1/validated-experiments**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 100 }),
  )
  await page.route("**/api/v1/checkpoints/checkpoint-complete", (route) => success(route, checkpoints[0]))
  await page.goto("/weights")

  const complete = page.getByRole("row").filter({ hasText: "完整 scaler 权重" })
  await expect(complete.getByRole("button", { name: "新建微调" })).toBeEnabled()
  await expect(complete.getByRole("button", { name: "新建评估" })).toBeEnabled()

  const partial = page.getByRole("row").filter({ hasText: "缺少 scaler 权重" })
  const evaluate = partial.getByRole("button", { name: "新建评估" })
  await expect(evaluate).toBeDisabled()
  await expect(evaluate).toHaveAttribute(
    "title",
    "评估需要 label_scaler 和 life_class_scaler；此权重缺少：label_scaler、life_class_scaler。",
  )
  await expect(partial.getByText("评估缺少：label_scaler、life_class_scaler")).toBeVisible()

  await complete.getByRole("button", { name: "新建微调" }).click()
  await expect(page).toHaveURL(/task=finetune&checkpoint=checkpoint-complete/)
})

test("component details open from the URL and copy the component name inline", async ({ page }) => {
  const component = {
    id: "component-model",
    scope: "model",
    type: "CPMLP",
    provider_commit: "commit",
    source_hash: "hash",
    origin: "provider",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  }
  await page.route("**/api/v1/components", (route) => success(route, [component]))
  await page.route("**/api/v1/components/**", (route) => success(route, { params: [] }))
  await page.goto("/components?open=component-model")

  const dialog = page.getByRole("dialog", { name: "CPMLP" })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: "复制组件名" }).click()
  await expect(dialog.getByRole("button", { name: "已复制组件名" })).toBeVisible()

  await dialog.getByRole("button", { name: "关闭" }).click()
  await expect(page).not.toHaveURL(/open=/)
})

test("operation logs link only object kinds that have a destination", async ({ page }) => {
  const entries = [
    ["experiment", "exp-1", "实验"],
    ["split", "split-1", "数据集"],
    ["analysis_run", "run-1", "分析"],
    ["component", "component-1", "组件"],
    ["checkpoint", "checkpoint-1", "权重"],
    ["analysis_index", "job-1", "分析索引"],
  ].map(([target_kind, target_id, target_name]) => ({
    id: `log-${target_id}`,
    created_at: now,
    category: "scheduler",
    action: "操作",
    target_kind,
    target_id,
    target_name,
    summary: "",
    detail: {},
    actor: null,
  }))
  await page.route("**/api/v1/operation-logs/meta", (route) =>
    success(route, { categories: [{ value: "scheduler", label: "调度任务" }] }),
  )
  await page.route("**/api/v1/operation-logs?**", (route) =>
    success(route, { items: entries, total: entries.length, page: 1, page_size: 50 }),
  )
  await page.goto("/system/operation-logs")

  const table = page.getByRole("table")
  await expect(table.getByRole("link", { name: "实验" })).toHaveAttribute("href", "/experiments/exp-1")
  await expect(table.getByRole("link", { name: "数据集" })).toHaveAttribute(
    "href",
    "/data?view=datasets&open=split-1",
  )
  await expect(table.getByRole("link", { name: "分析", exact: true })).toHaveCount(0)
  await expect(table.getByText("分析", { exact: true })).toBeVisible()
  await expect(table.getByRole("link", { name: "组件" })).toHaveAttribute(
    "href",
    "/components?open=component-1",
  )
  await expect(table.getByRole("link", { name: "权重" })).toHaveAttribute(
    "href",
    "/weights?open=checkpoint-1",
  )
  await expect(table.getByRole("link", { name: "分析索引" })).toHaveCount(0)
  await expect(table.getByText("分析索引", { exact: true })).toBeVisible()
})

test("single-model prediction preselects the experiment from the URL", async ({ page }) => {
  const summaries = ["exp-a", "exp-b"].map((id) => ({
    id,
    name: `实验 ${id}`,
    kind: "train",
    state: "succeeded",
    revision: 1,
    created_at: now,
    requested_device: "auto",
    effective_device: "cpu",
    actual_device: "cpu",
    actual_gpu_uuid: null,
    execution: null,
    collection: {},
  }))
  await page.route("**/api/v1/validated-experiments?**", (route) =>
    success(route, { items: summaries, total: 2, page: 1, page_size: 100 }),
  )
  await page.route("**/api/v1/validated-experiments/exp-b", (route) =>
    success(route, {
      id: "exp-b",
      experiment_id: "exp-b",
      name: "实验 exp-b",
      state: "succeeded",
      revision: 1,
      version: 1,
      requested_device: null,
      resolved_device: null,
      actual_device: null,
      actual_gpu_uuid: null,
      config_text: "",
      split_text: "",
      split_id: null,
      split_version: null,
      config_sha256: "c",
      split_sha256: "s",
      config: {},
      split: {},
      split_counts: { train: 0, val: 0, test: 0 },
      receipt: {},
      provider_commit: "commit",
      checkpoint_id: null,
      created_at: now,
    }),
  )
  await page.route("**/api/v1/experiments/exp-b/results", (route) =>
    success(route, { available: false, reason: "暂无结果" }),
  )
  await page.goto("/analysis/single-model?experiment=exp-b")

  await expect(page.getByRole("combobox", { name: "已完成实验" })).toHaveValue("exp-b")
})

test("scheduler task queue exposes the jobs anchor", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
    if (path === "/scheduler/jobs") return success(route, [])
    if (path === "/scheduler/resources") return success(route, [])
    if (path === "/scheduler/status") {
      return success(route, { enabled: true, node_id: null, last_action: null, reason: null })
    }
    return success(route, {})
  })
  await page.goto("/scheduler#jobs")
  await expect(page.getByRole("heading", { name: "任务队列" })).toHaveAttribute("id", "jobs")
})

test("multi-model comparison shows its first action when nothing is comparable", async ({ page }) => {
  await page.route("**/api/v1/validated-experiments?**", (route) =>
    success(route, { items: [], total: 0, page: 1, page_size: 100 }),
  )
  await page.goto("/analysis/multi-model")

  await expect(page.getByText("还没有可对比的实验")).toBeVisible()
  await expect(page.getByText("先完成至少两个数据集、任务和划分相同的实验。")).toBeVisible()
  await expect(page.getByRole("link", { name: "前往实验" })).toHaveAttribute("href", "/experiments")
})

const mergeSourceA = {
  ...readySplit,
  id: "77777777-7777-4777-8777-777777777777",
  name: "CALCE 合并来源 A",
  version: 1,
  counts: { train: 9, val: 2, test: 2 },
}
const mergeSourceB = {
  ...readySplit,
  id: "88888888-8888-4888-8888-888888888888",
  name: "CALCE 合并来源 B",
  version: 1,
  counts: { train: 8, val: 2, test: 3 },
}

test("both tabs share the page header, statistics, roots panel and content card", async ({ page }) => {
  await baseRoutes(page)
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, { items: [readySplit], total: 1, page: 1, page_size: 200 }),
  )
  await page.goto("/data")

  await expect(page.getByRole("heading", { name: "电池与数据集" })).toBeVisible()
  await expect(page.getByRole("button", { name: "电池", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("数据来源", { exact: true })).toBeVisible()
  await expect(page.getByText("可用电池", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("region", { name: "数据规模" }).getByText("数据集划分", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("heading", { name: "数据根目录" })).toBeVisible()
  await expect(page.getByText(/目录索引已就绪/)).toBeVisible()
  await expect(page.getByRole("heading", { name: "电池", exact: true })).toBeVisible()
  const batteryActions = page.locator("#battery-catalog")
  await expect(batteryActions.getByRole("link", { name: "新建数据集" }).first()).toBeVisible()

  await page.getByRole("button", { name: "数据集划分", exact: true }).click()
  await expect(page).toHaveURL(/view=datasets/)
  await expect(page.getByRole("heading", { name: "数据集划分" })).toBeVisible()
  const actions = page.locator(".split-actions")
  await expect(actions.getByRole("link", { name: "新建数据集" })).toBeVisible()
  await expect(actions.getByRole("button", { name: "导入 JSON" })).toBeVisible()
  await expect(actions.getByRole("button", { name: "合并数据集" })).toBeVisible()
  await expect(page.getByRole("columnheader", { name: "数据集划分" })).toBeVisible()
  await expect(page.getByText(/目录索引已就绪/)).toBeVisible()
  await expect(page.getByText("数据来源", { exact: true })).toBeVisible()
})

test("merges logical datasets and explains cross-group conflicts before creating", async ({ page }) => {
  const mergedId = "99999999-9999-4999-8999-999999999999"
  let mergePreviewBody: Record<string, unknown> | null = null
  let mergeBody: Record<string, unknown> | null = null

  await baseRoutes(page)
  await page.route("**/api/v1/splits?**", (route) =>
    success(route, {
      items: [mergeSourceA, mergeSourceB],
      total: 2,
      page: 1,
      page_size: 200,
    }),
  )
  await page.route("**/api/v1/splits/merge/preview", (route) => {
    mergePreviewBody = route.request().postDataJSON() as Record<string, unknown>
    return success(route, {
      sources: [
        {
          id: mergeSourceA.id,
          version: 1,
          name: mergeSourceA.name,
          counts: mergeSourceA.counts,
        },
        {
          id: mergeSourceB.id,
          version: 1,
          name: mergeSourceB.name,
          counts: mergeSourceB.counts,
        },
      ],
      counts: { all: 13, train: 9, val: 2, test: 2 },
      conflicts: [
        {
          battery_id: "battery-b1",
          file_name: "B1.pkl",
          source_id: sourceId,
          source_name: "CALCE",
          partitions: ["train", "test"],
          sources: [
            {
              id: mergeSourceA.id,
              version: 1,
              name: mergeSourceA.name,
              partition: "train",
            },
            {
              id: mergeSourceB.id,
              version: 1,
              name: mergeSourceB.name,
              partition: "test",
            },
          ],
        },
      ],
      execution_ready: true,
      resolution: { matched: 13, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
    })
  })
  const mergedSplit = {
    ...readySplit,
    id: mergedId,
    name: "CALCE 合并测试集",
    origin: "created",
    counts: { train: 9, val: 2, test: 2 },
    merged_from: [
      { id: mergeSourceA.id, version: 1, name: mergeSourceA.name },
      { id: mergeSourceB.id, version: 1, name: mergeSourceB.name },
    ],
  }
  await page.route("**/api/v1/splits/merge", (route) => {
    mergeBody = route.request().postDataJSON() as Record<string, unknown>
    return success(route, mergedSplit, 201)
  })
  await page.route(`**/api/v1/splits/${mergedId}`, (route) => success(route, mergedSplit))
  await page.goto("/data?view=datasets")

  await page.getByRole("button", { name: "合并数据集" }).click()
  const dialog = page.getByRole("dialog", { name: "合并数据集划分" })
  await expect(dialog).toBeVisible()
  const create = dialog.getByRole("button", { name: "合并并创建划分" })
  await expect(create).toBeDisabled()
  await expect(dialog.getByText("请选择至少一个数据集划分")).toBeVisible()

  await dialog.getByRole("checkbox", { name: `合并 ${mergeSourceA.name} v1` }).check()
  await dialog.getByRole("checkbox", { name: `合并 ${mergeSourceB.name} v1` }).check()
  await expect(dialog.getByText("请填写新数据集划分名称")).toBeVisible()
  await dialog.getByRole("textbox", { name: "新数据集划分名称" }).fill("CALCE 合并测试集")

  await expect(dialog.getByText("有 1 块电池同时出现在不同分组，已放入训练集")).toBeVisible()
  await expect(dialog.getByText("B1.pkl")).toBeVisible()
  await expect(dialog.getByText(`训练集 · ${mergeSourceA.name} v1`)).toBeVisible()
  await expect(dialog.getByText(`测试集 · ${mergeSourceB.name} v1`)).toBeVisible()
  await expect(dialog.getByText("合并至训练集")).toBeVisible()
  await expect(dialog.getByLabel("合并后的分组数量")).toContainText("9")
  await expect(create).toBeEnabled()
  expect(mergePreviewBody).toEqual({
    sources: [
      { id: mergeSourceA.id, version: 1 },
      { id: mergeSourceB.id, version: 1 },
    ],
  })

  await create.click()
  await expect(page).toHaveURL(new RegExp(`open=${mergedId}`))
  const detail = page.getByRole("dialog", { name: "CALCE 合并测试集" })
  await expect(detail).toBeVisible()
  await expect(detail.getByText("合并来源", { exact: true })).toBeVisible()
  await expect(detail.getByText(`${mergeSourceA.name} v1 + ${mergeSourceB.name} v1`)).toBeVisible()
  expect(mergeBody).toEqual({
    sources: [
      { id: mergeSourceA.id, version: 1 },
      { id: mergeSourceB.id, version: 1 },
    ],
    name: "CALCE 合并测试集",
  })
})
