import { expect, test } from "@playwright/test"

const now = "2026-12-05T10:00:00Z"

const categories = {
  form_factor: "圆柱 18650",
  cathode: "NCA",
  anode: "石墨",
  capacity_band: "3～<10 Ah",
  charge_protocol: "1 阶段",
  charge_control_kind: "倍率",
  discharge_protocol: "1 阶段",
  discharge_control_kind: "倍率",
  soc: "0～100%",
}

const protocol = {
  charge: {
    stage_count: 1,
    stages_with_numeric_control: 1,
    control_kinds: ["rate_in_C"],
    stages_without_numeric_control: [],
    soc_outside_0_1: [],
  },
  discharge: {
    stage_count: 1,
    stages_with_numeric_control: 1,
    control_kinds: ["rate_in_C"],
    stages_without_numeric_control: [],
    soc_outside_0_1: [],
  },
}

function cell(index: number) {
  const source = Math.floor(index / 61)
  return {
    battery_id: `battery-${index}`,
    source_id: `source-${source}`,
    source_name: `来源 ${source}`,
    file_name: `cell-${index}.pkl`,
    content_sha256: `hash-${index}`,
    is_duplicate: false,
    label: 100 + index,
    cycle_count: 120,
    cycle_max: 120,
    first_discharge_ah: 3,
    nominal_window_ah: 3.4,
    nominal_capacity_ah: 3.4,
    label_beyond_detail: false,
    categories,
    charge_rate_in_c: 1,
    discharge_rate_in_c: 1,
    protocol,
    flags: [],
    integrity_issues: 0,
    valid_discharge_points: 120,
  }
}

function trajectory(id: string) {
  return {
    battery_id: id,
    source_id: "source-0",
    file_name: `${id}.pkl`,
    label: 100,
    content_sha256: `hash-${id}`,
    metadata: {},
    points: { cycle: [1, 2, 3], relative: [100, 99, 98] },
    status: "ready",
    reason: null,
  }
}

const analysisJob = {
  id: "job-1",
  kind: "analysis_index",
  name: "建立分析索引",
  state: "queued",
  requested_device: "cpu",
  assigned_device: null,
  created_at: now,
  started_at: null,
  finished_at: null,
  progress: null,
  error: null,
  experiment_id: null,
}

type Scenario = {
  analysis: Record<string, unknown>
  jobs?: Record<string, unknown>[]
  cells?: ReturnType<typeof cell>[]
  failTrajectories?: number
}

async function mockApi(page: import("@playwright/test").Page, scenario: Scenario) {
  const requests: { path: string; method: string; body: unknown }[] = []
  const trajectoryBodies: { ids: string[]; limit: number; maxPoints: number | null }[] = []
  const classificationQueries: URLSearchParams[] = []
  let trajectoryCalls = 0

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const success = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data }),
      })
    let body: unknown = null
    try {
      body = request.postDataJSON()
    } catch {
      body = null
    }
    requests.push({ path, method: request.method(), body })

    if (request.method() === "GET" && path === "/batteries/classifications") {
      classificationQueries.push(url.searchParams)
      return success({ items: scenario.cells ?? [], next_cursor: null })
    }
    if (request.method() === "POST" && path === "/batteries/trajectories") {
      trajectoryCalls += 1
      if (scenario.failTrajectories && trajectoryCalls <= scenario.failTrajectories) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ message: "轨迹服务暂时不可用" }),
        })
      }
      const payload = body as { ids?: string[] }
      trajectoryBodies.push({
        ids: payload?.ids ?? [],
        limit: Number(url.searchParams.get("limit")),
        maxPoints: url.searchParams.has("max_points") ? Number(url.searchParams.get("max_points")) : null,
      })
      return success({
        items: (payload?.ids ?? []).map((id) => trajectory(id)),
        next_cursor: null,
      })
    }
    if (request.method() === "GET" && path === "/batteries/quality") {
      return success({
        complete: true,
        coverage: scenario.analysis.job
          ? {
              analyzed: scenario.analysis.analyzed,
              total: scenario.analysis.total,
              failed: scenario.analysis.failed,
              pending: scenario.analysis.pending,
            }
          : { analyzed: 1720, total: 1720, failed: 0, pending: 0 },
        generated_at: now,
        unique_cells: 1720,
        protocol_review_cells: 0,
        flag_counts: {},
        flag_labels: {},
        per_source: [],
      })
    }
    if (request.method() === "GET" && path === "/batteries/integrity") {
      return success({
        complete: true,
        coverage: { analyzed: 1720, total: 1720, failed: 0, pending: 0 },
        window_records: 100,
        generated_at: now,
        summary: {},
        per_source: [],
      })
    }
    if (request.method() === "GET" && path === "/batteries/analysis") {
      return success(scenario.analysis)
    }
    if (request.method() === "GET" && path === "/scheduler/jobs") {
      return success(scenario.jobs ?? [])
    }
    if (request.method() === "POST" && path === "/jobs/analysis-index") {
      return success({ ...analysisJob, id: "job-new" })
    }
    if (request.method() === "GET" && path === "/scheduler/resources") {
      return success([])
    }
    if (request.method() === "GET" && path === "/scheduler/status") {
      return success({ enabled: true, node_id: "node", last_action: null, reason: null })
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
    })
  })

  return { requests, trajectoryBodies, classificationQueries }
}

const completeAnalysis = {
  state: "idle",
  queued: 0,
  active: 0,
  active_files: [],
  workers: 4,
  total: 1720,
  analyzed: 1720,
  failed: 0,
  pending: 0,
  current: null,
  error: null,
  job: { total: 0, done: 0, up_to_date: 1720 },
}

const incompleteAnalysis = {
  ...completeAnalysis,
  state: "idle",
  analyzed: 500,
  pending: 1220,
  job: null,
}

test("loads only the sampled trajectories and explains the cap", async ({ page }) => {
  const cells = Array.from({ length: 305 }, (_, index) => cell(index))
  const mock = await mockApi(page, { analysis: completeAnalysis, cells })

  await page.goto("/data/overview")
  // The trajectory section is loaded only when it approaches the viewport.
  await page.locator("#trajectory-loading-title").scrollIntoViewIfNeeded()
  await expect(
    page.getByText("绘制 300 / 305 块（按目录顺序等间隔抽取，缩小筛选范围可查看其余电池）", {
      exact: true,
    }),
  ).toBeVisible()
  await expect(page.getByRole("img", { name: /300 块电池的相对容量退化轨迹/ })).toBeVisible()

  expect(mock.classificationQueries[0]?.get("limit")).toBe("1000")
  expect(mock.trajectoryBodies).toHaveLength(2)
  const ids = mock.trajectoryBodies.flatMap((body) => body.ids)
  expect(ids).toHaveLength(300)
  expect(new Set(ids).size).toBe(300)
  for (const body of mock.trajectoryBodies) {
    expect(body.ids.length).toBeLessThanOrEqual(200)
    expect(body.limit).toBeLessThanOrEqual(200)
    expect(body.maxPoints).toBe(400)
  }
})

test("keeps the trajectory error and retries the sampled request", async ({ page }) => {
  const mock = await mockApi(page, {
    analysis: completeAnalysis,
    cells: [cell(0)],
    failTrajectories: 2,
  })

  await page.goto("/data/overview")
  await page.locator("#trajectory-loading-title").scrollIntoViewIfNeeded()
  await expect(page.getByText(/轨迹读取失败：轨迹服务暂时不可用/)).toBeVisible()
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(page.getByText("绘制 1 / 1 块电池", { exact: true })).toBeVisible()
  expect(mock.trajectoryBodies).toHaveLength(1)
})

test("shows the running job progress from zero while coverage stays as text", async ({ page }) => {
  await mockApi(page, {
    analysis: {
      ...incompleteAnalysis,
      state: "running",
      job: { total: 1720, done: 120, up_to_date: 0 },
    },
    jobs: [{ ...analysisJob, state: "running", assigned_device: "cpu", started_at: now }],
  })

  await page.goto("/data/overview")
  await expect(page.getByText("已分析 500 / 1,720 块电池", { exact: true })).toBeVisible()
  await expect(page.getByText("本次 120 / 1,720", { exact: true })).toBeVisible()
  const bar = page.getByRole("progressbar", { name: "电池分析进度" })
  await expect(bar).toHaveAttribute("aria-valuenow", "120")
  await expect(bar).toHaveAttribute("aria-valuemax", "1720")
})

test("reports an up-to-date normal check and rebuilds with force", async ({ page }) => {
  const mock = await mockApi(page, { analysis: completeAnalysis })

  await page.goto("/data/overview")
  await expect(page.getByText("全部 1,720 块电池已是最新", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "重建索引", exact: true }).click()

  await expect.poll(() => mock.requests.filter((item) => item.path === "/jobs/analysis-index").length).toBe(1)
  const start = mock.requests.find((item) => item.path === "/jobs/analysis-index")
  expect(start?.method).toBe("POST")
  expect(start?.body).toMatchObject({ force: true })
})

test("starts a normal job while the index is incomplete", async ({ page }) => {
  const mock = await mockApi(page, { analysis: incompleteAnalysis })

  await page.goto("/data/overview")
  await expect(page.getByRole("button", { name: "强制重建", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "建立分析索引", exact: true }).click()

  await expect.poll(() => mock.requests.filter((item) => item.path === "/jobs/analysis-index").length).toBe(1)
  const start = mock.requests.find((item) => item.path === "/jobs/analysis-index")
  expect(start?.body ?? {}).not.toHaveProperty("force")
})

test("forces a rebuild from the quiet secondary action", async ({ page }) => {
  const mock = await mockApi(page, { analysis: incompleteAnalysis })

  await page.goto("/data/overview")
  await page.getByRole("button", { name: "强制重建", exact: true }).click()

  await expect.poll(() => mock.requests.filter((item) => item.path === "/jobs/analysis-index").length).toBe(1)
  const start = mock.requests.find((item) => item.path === "/jobs/analysis-index")
  expect(start?.body).toMatchObject({ force: true })
})

test("keeps only the primary action in the compact control", async ({ page }) => {
  await mockApi(page, { analysis: incompleteAnalysis })

  await page.goto("/data/trends")
  await expect(page.getByRole("button", { name: "建立分析索引", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "强制重建", exact: true })).toHaveCount(0)
})
