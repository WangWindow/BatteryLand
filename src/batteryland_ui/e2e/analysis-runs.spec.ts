import { expect, type Page, test } from "@playwright/test"

type Run = {
  id: string
  kind: "battery_index" | "domain_shift"
  title: string
  state: "queued" | "running" | "paused" | "succeeded" | "failed" | "cancelled"
  progress_done: number
  progress_total: number
  progress_unit: string | null
  params: Record<string, unknown>
  summary: string | null
  error: string | null
  scheduler_job_id: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  archived_at: string | null
  result?: Record<string, unknown> | null
}

const meta = {
  kinds: [
    { value: "battery_index", label: "分析索引" },
    { value: "domain_shift", label: "域差异分析" },
  ],
  states: [
    { value: "queued", label: "排队中" },
    { value: "running", label: "运行中" },
    { value: "paused", label: "已暂停" },
    { value: "succeeded", label: "已完成" },
    { value: "failed", label: "失败" },
    { value: "cancelled", label: "已取消" },
  ],
}

function run(patch: Partial<Run> = {}): Run {
  return {
    id: "run-1",
    kind: "battery_index",
    title: "全库分析索引",
    state: "running",
    progress_done: 12,
    progress_total: 30,
    progress_unit: "块电池",
    params: { source_ids: [], force: false },
    summary: null,
    error: null,
    scheduler_job_id: null,
    created_at: "2026-12-05T10:00:00Z",
    started_at: "2026-12-05T10:01:00Z",
    finished_at: null,
    archived_at: null,
    result: null,
    ...patch,
  }
}

const coverageResult = {
  coverage: { analyzed: 30, failed: 1, pending: 2, total: 33 },
  sources: [
    { source_id: "calce", name: "CALCE", total: 20, analyzed: 20, failed: 0, pending: 0 },
    { source_id: "hnei", name: "HNEI", total: 13, analyzed: 10, failed: 1, pending: 2 },
  ],
}

const physicalResult = {
  summary: { source_count: 1, target_count: 1, feature_count: 2, sample_count: 42, sample_unit: "循环" },
  representation: { feature_space: "physical", model: null },
  datasets: [
    {
      source_id: "calce",
      name: "CALCE",
      domain: "源域",
      cells: 8,
      samples: 400,
      extracted_cycles: 320,
      nominal_capacity_range: "1.1–1.2",
      temperature_coverage: 0.9,
    },
    {
      source_id: "hnei",
      name: "HNEI",
      domain: "目标域",
      cells: 6,
      samples: 300,
      extracted_cycles: 260,
      nominal_capacity_range: "1.8–2.0",
      temperature_coverage: null,
    },
  ],
  features: [
    { name: "avg_voltage", group: "电压统计" },
    { name: "temp_max", group: "温度" },
  ],
  dropped_features: [{ feature: "unused", reason: "覆盖率不足" }],
  pca: {
    points: [
      { dataset: "calce", dataset_name: "CALCE", domain: "源域", cell_uid: "C1", pc1: 0.1, pc2: 0.2 },
      { dataset: "hnei", dataset_name: "HNEI", domain: "目标域", cell_uid: "H1", pc1: -0.3, pc2: 0.4 },
    ],
    explained_variance: [0.6, 0.2],
    loadings: { PC1: [{ feature: "avg_voltage", loading: 0.9 }] },
  },
  shift: [
    {
      feature: "avg_voltage",
      group: "电压统计",
      source_mean: 3.4,
      target_mean: 3.7,
      source_std: 0.1,
      target_std: 0.2,
      wd_norm: 0.42,
      smd: 1.5,
      n_source: 400,
      n_target: 300,
    },
  ],
  pairwise: [
    { source_id: "calce", source_name: "CALCE", target_id: "hnei", target_name: "HNEI", mean_distance: 0.37 },
  ],
}

const indexDone = run({
  id: "idx-done",
  title: "全库分析索引（已完成）",
  state: "succeeded",
  progress_done: 33,
  progress_total: 33,
  created_at: "2026-12-04T09:00:00Z",
  started_at: "2026-12-04T09:01:00Z",
  finished_at: "2026-12-04T09:20:00Z",
  summary: "已分析 30 块电池，1 块读取失败，2 块待处理",
  params: { source_ids: [], force: false },
  result: coverageResult,
})

const domainRun = run({
  id: "ds-run",
  kind: "domain_shift",
  title: "CALCE → HNEI 物理特征",
  state: "succeeded",
  progress_done: 0,
  progress_total: 0,
  progress_unit: null,
  created_at: "2026-12-04T08:00:00Z",
  started_at: "2026-12-04T08:00:10Z",
  finished_at: "2026-12-04T08:03:00Z",
  summary: "比较 2 个数据集、2 个特征",
  params: {
    source_ids: ["calce"],
    target_ids: ["hnei"],
    level: "cycle",
    stride: 1,
    max_cycles: 200,
    minimum_coverage: 0.5,
    feature_space: "physical",
    feature_groups: [],
    excluded_features: [],
    seed: 42,
    points_per_dataset: 3000,
    pca_fit: "all",
  },
  result: physicalResult,
})

function routeBackend(
  page: Page,
  handlers: {
    runs?: () => Run[]
    detail?: (id: string) => Run | undefined
    onRerun?: (id: string) => Run
    onArchive?: (id: string) => void
    queries?: (params: Record<string, string>) => void
  },
) {
  return page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const fulfill = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data }),
      })
    if (request.method() === "GET" && path === "/analysis-runs/meta") return fulfill(meta)
    if (request.method() === "GET" && path === "/analysis-runs") {
      handlers.queries?.({
        q: url.searchParams.get("q") ?? "",
        kind: url.searchParams.get("kind") ?? "",
        state: url.searchParams.get("state") ?? "",
        page: url.searchParams.get("page") ?? "",
        page_size: url.searchParams.get("page_size") ?? "",
      })
      const q = url.searchParams.get("q") ?? ""
      const kind = url.searchParams.get("kind") ?? ""
      const state = url.searchParams.get("state") ?? ""
      const pageNumber = Number(url.searchParams.get("page") ?? "1")
      const pageSize = Number(url.searchParams.get("page_size") ?? "50")
      const items = (handlers.runs?.() ?? []).filter(
        (item) =>
          (!q || item.title.includes(q)) && (!kind || item.kind === kind) && (!state || item.state === state),
      )
      const start = (pageNumber - 1) * pageSize
      return fulfill({
        items: items.slice(start, start + pageSize),
        total: items.length,
        page: pageNumber,
        page_size: pageSize,
      })
    }
    if (request.method() === "GET" && path.startsWith("/analysis-runs/")) {
      const id = path.split("/")[2] ?? ""
      const item = handlers.detail?.(id)
      return item ? fulfill(item) : fulfill({ message: "not found" }, 404)
    }
    if (request.method() === "POST" && path.startsWith("/analysis-runs/") && path.endsWith("/rerun")) {
      const id = path.split("/")[2] ?? ""
      const fresh = handlers.onRerun?.(id)
      return fresh ? fulfill(fresh) : fulfill({ message: "not found" }, 404)
    }
    if (request.method() === "DELETE" && path.startsWith("/analysis-runs/")) {
      const id = path.split("/")[2] ?? ""
      handlers.onArchive?.(id)
      return fulfill({ id, archived_at: "2026-12-05T11:00:00Z" })
    }
    return fulfill({ message: `Unmocked ${request.method()} ${path}` }, 404)
  })
}

test("lists both kinds with honest progress and opens the result", async ({ page }) => {
  const items = [run({ created_at: "2026-12-05T10:00:00Z" }), domainRun]
  await routeBackend(page, { runs: () => items, detail: (id) => items.find((item) => item.id === id) })

  await page.goto("/analysis/runs")
  await expect(page.getByRole("heading", { name: "分析记录" })).toBeVisible()
  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(2)

  const indexRow = rows.filter({ hasText: "全库分析索引" })
  await expect(indexRow).toContainText("分析索引")
  await expect(indexRow).toContainText("运行中")
  await expect(indexRow).toContainText("12 / 30 块电池")
  await expect(indexRow.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "12")
  await expect(indexRow).not.toContainText("已分析") // a running index has no summary line

  const domainRow = rows.filter({ hasText: "CALCE → HNEI 物理特征" })
  await expect(domainRow).toContainText("域差异分析")
  await expect(domainRow).toContainText("已完成")
  await expect(domainRow).toContainText("比较 2 个数据集、2 个特征")
  await expect(domainRow).toContainText("—")
  await expect(domainRow.getByRole("progressbar")).toHaveCount(0)

  await domainRow.getByRole("link", { name: "查看结果" }).click()
  await expect(page).toHaveURL(/\/analysis\/runs\/ds-run$/)
  await expect(page.getByRole("heading", { name: "CALCE → HNEI 物理特征" })).toBeVisible()
})

test("search and kind/state filters hit the endpoint with the right params", async ({ page }) => {
  const queries: Record<string, string>[] = []
  await routeBackend(page, {
    runs: () => [run(), domainRun],
    queries: (params) => queries.push(params),
  })

  await page.goto("/analysis/runs")
  await expect(page.locator("tbody tr")).toHaveCount(2)

  await page.getByRole("textbox", { name: "搜索分析记录" }).fill("CALCE")
  // The search is debounced, so wait for the request instead of the rows.
  await expect.poll(() => queries.at(-1)).toMatchObject({ q: "CALCE", page: "1" })
  await expect(page.locator("tbody tr").filter({ hasText: "CALCE → HNEI 物理特征" })).toHaveCount(1)

  await page.getByRole("combobox", { name: "分析类型" }).selectOption("battery_index")
  await expect(page.getByText("没有匹配的分析记录")).toBeVisible()
  expect(queries.at(-1)).toMatchObject({ q: "CALCE", kind: "battery_index", page: "1" })

  await page.getByRole("textbox", { name: "搜索分析记录" }).fill("")
  await expect.poll(() => queries.at(-1)).toMatchObject({ q: "" })
  await page.getByRole("combobox", { name: "分析类型" }).selectOption("")
  await page.getByRole("combobox", { name: "分析状态" }).selectOption("succeeded")
  await expect(page.locator("tbody tr").filter({ hasText: "CALCE → HNEI 物理特征" })).toHaveCount(1)
  await expect.poll(() => queries.at(-1)).toMatchObject({ kind: "", state: "succeeded", q: "" })
})

test("pages through the list 50 at a time", async ({ page }) => {
  const items: Run[] = []
  // The backend returns newest first; larger n is newer.
  for (let n = 120; n >= 1; n--) {
    items.push(
      run({ id: `run-${String(n).padStart(3, "0")}`, title: `分析索引 ${String(n).padStart(3, "0")}` }),
    )
  }
  await routeBackend(page, { runs: () => items })

  await page.goto("/analysis/runs")
  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText("分析索引 120")
  await expect(page.getByText("120 项 · 第 1 / 3 页")).toBeVisible()

  await page.getByRole("button", { name: "下一页" }).click()
  await expect(rows.first()).toContainText("分析索引 070")
  await expect(page.getByText("120 项 · 第 2 / 3 页")).toBeVisible()
})

test("index detail shows coverage, per-source table and a link to the overview", async ({ page }) => {
  await routeBackend(page, {
    runs: () => [indexDone],
    detail: (id) => (id === "idx-done" ? indexDone : undefined),
  })

  await page.goto("/analysis/runs/idx-done")
  await expect(page.getByRole("heading", { name: "全库分析索引（已完成）" })).toBeVisible()
  await expect(page.getByText("范围")).toBeVisible()
  await expect(page.getByText("全部电池", { exact: true })).toBeVisible()
  await expect(page.getByText("强制重建")).toBeVisible()
  await expect(page.getByText("否", { exact: true })).toBeVisible()

  for (const [label, value] of [
    ["已分析", "30"],
    ["读取失败", "1"],
    ["待处理", "2"],
    ["电池总数", "33"],
  ] as const) {
    const metrics = page.locator("section[aria-labelledby='run-result-title'] .grid > div")
    await expect(metrics.filter({ hasText: label })).toContainText(value)
  }

  const sourceRow = page.locator("tbody tr").filter({ hasText: "HNEI" })
  await expect(sourceRow).toContainText("13")
  await expect(sourceRow).toContainText("10")
  await expect(sourceRow).toContainText("1")
  await expect(sourceRow).toContainText("2")

  await expect(
    page.getByRole("region", { name: "分析结果" }).getByRole("link", { name: "数据概览" }),
  ).toHaveAttribute("href", "/data/overview")
})

test("domain-shift detail renders the stored physical result without recomputation", async ({ page }) => {
  let distributionRequested = false
  await routeBackend(page, {
    runs: () => [domainRun],
    detail: (id) => (id === "ds-run" ? domainRun : undefined),
  })
  await page.route("**/api/v1/domain-shift/**", (route) => {
    distributionRequested = true
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" })
  })

  await page.goto("/analysis/runs/ds-run")
  await expect(page.getByRole("heading", { name: "CALCE → HNEI 物理特征" })).toBeVisible()
  await expect(page.getByRole("region", { name: "分析参数" }).getByText("特征空间")).toBeVisible()
  await expect(
    page.getByRole("region", { name: "分析参数" }).getByText("物理特征", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText("源域数据集").first()).toBeVisible()
  await expect(page.getByText("CALCE", { exact: true }).first()).toBeVisible()
  await expect(page.getByText("目标域数据集").first()).toBeVisible()
  await expect(page.getByText("HNEI", { exact: true }).first()).toBeVisible()
  await expect(page.getByText("最低覆盖率")).toBeVisible()
  await expect(page.getByText("50%", { exact: true })).toBeVisible()

  await expect(page.getByText("参与比较的特征")).toBeVisible()
  const datasetRow = page.locator("tbody tr").filter({ hasText: "目标域" }).filter({ hasText: "HNEI" })
  await expect(datasetRow.first()).toContainText("300")
  await page.getByRole("button", { name: /被剔除的特征/ }).click()
  await expect(page.locator("tbody tr").filter({ hasText: "覆盖率不足" })).toBeVisible()

  await page.getByRole("tab", { name: "特征差异" }).click()
  const shiftRow = page.locator("tbody tr").filter({ hasText: "avg_voltage" }).first()
  await expect(shiftRow).toContainText("电压统计")
  await expect(shiftRow).toContainText("0.4200")
  await expect(page.locator("tbody tr").filter({ hasText: "0.370" }).first()).toBeVisible()

  await expect(page.getByText(/单特征分布图不随记录保存/)).toBeVisible()
  await expect(page.getByRole("tab", { name: "单特征分布" })).toHaveCount(0)
  expect(distributionRequested).toBe(false)
})

test("rerun posts and opens the new run, showing its error when it fails", async ({ page }) => {
  const newRun = run({
    id: "idx-new",
    title: "全库分析索引",
    state: "failed",
    progress_done: 0,
    progress_total: 0,
    progress_unit: null,
    error: "数据源 CALCE 暂不可用",
    summary: null,
    created_at: "2026-12-05T12:00:00Z",
    started_at: null,
  })
  const items = [run()]
  await routeBackend(page, {
    runs: () => items,
    detail: (id) => (id === "idx-new" ? newRun : items.find((item) => item.id === id)),
    onRerun: (id) => {
      expect(id).toBe("run-1")
      return newRun
    },
  })

  await page.goto("/analysis/runs")
  const indexRow = page.locator("tbody tr").filter({ hasText: "全库分析索引" })
  await indexRow.getByRole("button", { name: "重新运行" }).click()

  await expect(page).toHaveURL(/\/analysis\/runs\/idx-new$/)
  await expect(page.getByRole("heading", { name: "全库分析索引" })).toBeVisible()
  await expect(page.getByText("失败", { exact: true })).toBeVisible()
  await expect(page.getByText("数据源 CALCE 暂不可用")).toBeVisible()
})

test("archives a run after naming it in the confirmation, then removes the row", async ({ page }) => {
  const items = [run(), domainRun]
  const archived: string[] = []
  await routeBackend(page, {
    runs: () => items.filter((item) => !archived.includes(item.id)),
    onArchive: (id) => archived.push(id),
  })

  await page.goto("/analysis/runs")
  const rows = page.locator("tbody tr")
  await expect(rows).toHaveCount(2)

  await rows.filter({ hasText: "全库分析索引" }).getByRole("button", { name: "删除" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("确定删除“全库分析索引”吗")
  await expect(dialog).toContainText("分析索引")
  await dialog.getByRole("button", { name: "删除分析记录" }).click()

  await expect(rows.filter({ hasText: "全库分析索引" })).toHaveCount(0)
  await expect(rows.filter({ hasText: "CALCE → HNEI 物理特征" })).toHaveCount(1)
  expect(archived).toEqual(["run-1"])
})

test("renders a stored model-space result with the embedding view", async ({ page }) => {
  const modelRun = run({
    id: "ds-model",
    kind: "domain_shift",
    title: "CALCE → HNEI 模型特征",
    state: "succeeded",
    progress_done: 0,
    progress_total: 0,
    progress_unit: null,
    summary: null,
    created_at: "2026-12-04T07:00:00Z",
    params: {
      source_ids: ["calce"],
      target_ids: ["hnei"],
      level: "cell",
      stride: 2,
      max_cycles: 0,
      feature_space: "model",
      projection_method: "tsne",
      pool_dim: 64,
      pca_dim: 50,
      tsne_perplexity: 30,
    },
    result: {
      summary: { source_count: 1, target_count: 1, feature_count: 64, sample_count: 14, sample_unit: "电池" },
      representation: {
        feature_space: "model",
        model_type: "cnn",
        weight_source: "checkpoint",
        checkpoint_name: "best.pt",
        model: { experiment_id: "exp-1", checkpoint_id: "ckpt-1", layer: "embedding" },
      },
      model_analysis: {
        method: "tsne",
        input_dimensions: 128,
        pooled_dimensions: 64,
        pca_dimensions: 50,
        perplexity: 30,
        explained_variance: [],
        reference_threshold: null,
        warnings: ["样本较少，perplexity 已自动降低"],
        points: [
          {
            dataset: "calce",
            dataset_name: "CALCE",
            domain: "源域",
            cell_uid: "C1",
            x: 0.1,
            y: 0.2,
            cycle_number: null,
          },
          {
            dataset: "hnei",
            dataset_name: "HNEI",
            domain: "目标域",
            cell_uid: "H1",
            x: -0.2,
            y: 0.1,
            cycle_number: null,
          },
        ],
        similarities: [
          {
            target_id: "hnei",
            target_name: "HNEI",
            samples: 6,
            centroid_cosine_distance: 0.12,
            mean_nearest_source_distance: 0.34,
            outside_source_fraction: 0.2,
          },
        ],
        matches: [
          {
            target_id: "hnei",
            target_name: "HNEI",
            cell_uid: "H1",
            nearest_source_id: "calce",
            nearest_source_name: "CALCE",
            nearest_source_cell_uid: "C1",
            cosine_distance: 0.2,
            outside_source: false,
          },
        ],
      },
      datasets: physicalResult.datasets,
      features: [],
      dropped_features: [],
      pca: { points: [], explained_variance: [], loadings: {} },
      shift: [],
      pairwise: [],
    },
  })
  await routeBackend(page, {
    runs: () => [modelRun],
    detail: (id) => (id === "ds-model" ? modelRun : undefined),
  })

  await page.goto("/analysis/runs/ds-model")
  await expect(page.getByRole("heading", { name: "CALCE → HNEI 模型特征" })).toBeVisible()
  await expect(page.getByText("模型特征", { exact: true })).toBeVisible()
  await expect(page.getByText("cnn · best.pt")).toBeVisible()
  await expect(page.getByText("源域与目标域的特征空间")).toBeVisible()
  await expect(page.getByText("目标域与源域的接近程度")).toBeVisible()
  const similarityRow = page.locator("tbody tr").filter({ hasText: "HNEI" }).filter({ hasText: "6" })
  await expect(similarityRow.first()).toContainText("0.1200")
  await expect(page.getByText("样本较少，perplexity 已自动降低")).toBeVisible()
  await expect(page.locator("canvas").first()).toBeVisible()
})

test("shows an empty state pointing at where analyses come from", async ({ page }) => {
  await routeBackend(page, { runs: () => [] })

  await page.goto("/analysis/runs")
  await expect(page.getByText("暂无分析记录")).toBeVisible()
  await expect(page.getByText(/分析记录来自「数据概览」的分析索引/)).toBeVisible()
  await expect(page.getByRole("link", { name: "前往数据概览" })).toHaveAttribute("href", "/data/overview")
  await expect(page.getByRole("link", { name: "前往域差异分析" })).toHaveAttribute(
    "href",
    "/analysis/domain-shift",
  )
})
