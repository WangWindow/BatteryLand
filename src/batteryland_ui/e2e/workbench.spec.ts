import { expect, test } from "@playwright/test"
import { defaultConfigSchema, successFor } from "./fixtures"
import { editorContent, setYaml } from "./monaco"

const sourceId = "11111111-1111-4111-8111-111111111111"
const splitId = "22222222-2222-4222-8222-222222222222"
const experimentId = "33333333-3333-4333-8333-333333333333"
const problematicSplitId = "66666666-6666-4666-8666-666666666666"
const now = "2026-10-25T10:00:00Z"
const source = {
  id: sourceId,
  name: "CALCE",
  root_alias: "battery_life",
  group_prefix: "CALCE",
  revision: 1,
  battery_count: 10,
  available_battery_count: 10,
  availability: "available",
  created_at: now,
}
const batteries = Array.from({ length: 10 }, (_, index) => ({
  id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
  source_id: sourceId,
  file_name: `B${index + 1}.pkl`,
  relative_key: `CALCE/B${index + 1}.pkl`,
  parent_battery_id: null,
  metadata: { chemistry: "LCO", nominal_capacity_ah: 1.1 + index / 10, temperature_c: 25 },
  availability: "available",
  file_size_bytes: 1024,
  modified_at_ns: 1792915200000000000,
  created_at: now,
}))
const problematicSplit = {
  id: problematicSplitId,
  name: "Incomplete built-in dataset",
  sources: [{ source_id: sourceId, source_revision: 1, root_alias: "battery_life" }],
  origin: "builtin",
  source_ref: "datasets/batteryLife/data_split/incomplete.json",
  read_only: true,
  execution_ready: false,
  resolution: {
    matched: 2,
    missing: 1,
    ambiguous: 0,
    duplicates: 0,
    issues: [{ file_name: "MISSING.pkl", status: "missing", candidates: [] }],
  },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 1, val: 1, test: 1 },
  payload: {
    provider_split: {
      dataset: "Incomplete built-in dataset",
      train: ["MISSING.pkl"],
      val: ["B4.pkl"],
      test: ["B5.pkl"],
    },
  },
  statistics: null,
  created_at: now,
}
const components = [
  ["task", "BatteryLifeRun"],
  ["runtime", "accelerator"],
  ["datafactory", "BatteryLifeDatasetFactory"],
  ["model", "CPMLP"],
  ["optimizers", "adamBuilder"],
  ["schedulers", "oneCycleLRBuilder"],
  ["loss", "mse"],
  ["metric", "mape"],
  ["metric", "mae"],
  ["validate", "batteryLifeValidate"],
].map(([scope, type], index) => ({
  id: `component-${index}`,
  scope,
  type,
  provider_commit: "provider-commit",
  source_hash: `hash-${index}`,
  origin: "builtin",
  resource_ref: null,
  schema:
    scope === "datafactory"
      ? {
          params: [
            {
              name: "split_file",
              annotation: "str | None",
              required: false,
              has_default: true,
              default: null,
              default_serializable: true,
              configurable: false,
            },
          ],
          defaults: { split_file: null },
        }
      : { params: [] },
}))

test("creates a split, validates a config, saves and submits an experiment", async ({ page }) => {
  let split: Record<string, unknown> | null = null
  let importedSplit: Record<string, unknown> | null = null
  let logicalDataset: Record<string, unknown> | null = null
  let experiment: Record<string, unknown> | null = null
  let submitted = false
  let previewRequest: Record<string, unknown> = {}
  let validationRequest: Record<string, unknown> = {}

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const success = successFor(route)

    if (request.method() === "GET" && path === "/data-sources") {
      return success({ items: [source], total: 1, page: 1, page_size: 200 })
    }
    if (path === "/dataset-roots") {
      return success([
        {
          root_alias: source.root_alias,
          availability: "available",
          descriptor: { present: false, datasets: [], issues: [] },
        },
      ])
    }
    if (path === `/batteries/${batteries[0].id}`) return success(batteries[0])
    if (path === `/batteries/${batteries[0].id}/analysis`) {
      return success({ ...batteries[0], status: "ready", label: 624, cycle_count: 0 })
    }
    if (request.method() === "GET" && path === "/catalog/status") {
      return success({
        state: "ready",
        generation: 1,
        file_count: 10,
        source_count: 1,
        started_at: now,
        completed_at: now,
        error: null,
      })
    }
    if (request.method() === "GET" && path === "/batteries") {
      return success({ items: batteries, total: batteries.length, page: 1, page_size: 120 })
    }
    if (request.method() === "POST" && path === "/logical-datasets/preview") {
      const body = request.postDataJSON() as { source_selections: { battery_ids: string[] }[] }
      const ids = new Set(body.source_selections.flatMap((item) => item.battery_ids))
      const items = batteries.filter((item) => ids.has(item.id))
      return success({ items, total: items.length, page: 1, page_size: 40 })
    }
    if (request.method() === "POST" && path === "/logical-datasets") {
      const body = request.postDataJSON() as Record<string, unknown>
      const selections = body.source_selections as { battery_ids: string[] }[]
      const memberIds = selections.flatMap((item) => item.battery_ids)
      logicalDataset = {
        id: "44444444-4444-4444-8444-444444444444",
        name: body.name,
        description: body.description,
        source_snapshot: [{ source_id: sourceId, source_name: "CALCE", source_revision: 1 }],
        member_count: memberIds.length,
        stale: false,
        created_at: now,
      }
      return success(logicalDataset, 201)
    }
    if (request.method() === "GET" && path === "/logical-datasets") {
      const items = logicalDataset ? [logicalDataset] : []
      return success({ items, total: items.length, page: 1, page_size: 50 })
    }
    if (request.method() === "GET" && path === `/logical-datasets/${logicalDataset?.id}`) {
      return success(logicalDataset)
    }
    if (request.method() === "GET" && path === `/logical-datasets/${logicalDataset?.id}/members`) {
      return success({
        items: batteries.slice(0, Number(logicalDataset?.member_count ?? 0)),
        total: logicalDataset?.member_count ?? 0,
        page: 1,
        page_size: 50,
      })
    }
    if (request.method() === "GET" && path === "/training/config-schema") return success(defaultConfigSchema)
    if (request.method() === "GET" && path === "/training/tasks") {
      return success([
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
      ])
    }
    if (request.method() === "GET" && path === "/components") return success(components)
    if (request.method() === "GET" && /^\/components\/[^/]+\/[^/]+\/schema$/.test(path)) {
      const [, , scope, type] = path.split("/")
      const component = components.find(
        (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
      )
      return success(component?.schema ?? { params: [], required: [], accepts_extra_params: true })
    }
    if (request.method() === "GET" && path === "/scheduler/resources") return success([])
    if (request.method() === "GET" && path === "/splits") {
      const items = [split, importedSplit, problematicSplit].filter(
        (item): item is Record<string, unknown> => item !== null,
      )
      return success({ items, total: items.length, page: 1, page_size: 100 })
    }
    if (request.method() === "POST" && path === "/splits/preview") {
      previewRequest = request.postDataJSON() as Record<string, unknown>
      return success({
        source_revisions: { [sourceId]: 1 },
        counts: { all: 5, train: 3, val: 1, test: 1 },
        execution_ready: true,
        resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
      })
    }
    if (request.method() === "POST" && path === "/splits/import/preview") {
      return success({
        name: "Imported baseline",
        counts: { train: 3, val: 1, test: 1 },
        resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
        execution_ready: true,
      })
    }
    if (request.method() === "POST" && path === "/splits/import") {
      importedSplit = {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Imported baseline",
        sources: [{ source_id: sourceId, source_revision: 1, root_alias: "battery_life" }],
        origin: "imported",
        source_ref: null,
        read_only: false,
        execution_ready: true,
        resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
        revision: 1,
        head_version: 1,
        version: 1,
        counts: { train: 3, val: 1, test: 1 },
        payload: null,
        statistics: null,
        created_at: now,
      }
      return success(importedSplit, 201)
    }
    if (request.method() === "PUT" && path === "/splits/55555555-5555-4555-8555-555555555555") {
      const body = request.postDataJSON() as Record<string, unknown>
      importedSplit = {
        ...importedSplit,
        name: body.name,
        revision: 2,
        head_version: 2,
        version: 2,
      }
      return success(importedSplit)
    }
    if (request.method() === "POST" && path === "/splits") {
      const body = request.postDataJSON() as Record<string, unknown>
      split = {
        id: splitId,
        name: body.name,
        sources: [{ source_id: sourceId, source_revision: 1, root_alias: "battery_life" }],
        origin: "created",
        source_ref: null,
        read_only: false,
        execution_ready: true,
        resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
        revision: 1,
        head_version: 1,
        version: 1,
        counts: { train: 3, val: 1, test: 1 },
        payload: null,
        statistics: null,
        created_at: now,
      }
      return success(split, 201)
    }
    if (request.method() === "GET" && path === `/splits/${splitId}`) return success(split)
    if (request.method() === "GET" && path === `/splits/${problematicSplitId}`)
      return success(problematicSplit)
    if (request.method() === "GET" && path === `/splits/${String(importedSplit?.id ?? "")}`)
      return success(importedSplit)
    if (request.method() === "GET" && path === `/splits/${problematicSplitId}/members`)
      return success({ items: [], total: 0, page: 1, page_size: 100 })
    if (request.method() === "GET" && path === "/splits/55555555-5555-4555-8555-555555555555/members") {
      const partition = url.searchParams.get("partition")
      const names =
        partition === "train" ? ["B1.pkl", "B2.pkl", "B3.pkl"] : partition === "val" ? ["B4.pkl"] : ["B5.pkl"]
      const items = batteries.filter((item) => names.includes(item.file_name))
      return success({ items, total: items.length, page: 1, page_size: 100 })
    }
    if (request.method() === "GET" && path === `/splits/${splitId}/members`) {
      const partition = url.searchParams.get("partition")
      const query = url.searchParams.get("q")?.toLocaleLowerCase() ?? ""
      // Without a partition the API returns every member (the 全部 scope).
      const names = !partition
        ? ["B1.pkl", "B2.pkl", "B3.pkl", "B4.pkl", "B5.pkl"]
        : partition === "train"
          ? ["B1.pkl", "B2.pkl", "B3.pkl"]
          : partition === "val"
            ? ["B4.pkl"]
            : ["B5.pkl"]
      const items = batteries
        .filter(
          (item) => names.includes(item.file_name) && item.file_name.toLocaleLowerCase().includes(query),
        )
        .map((item) => (item.file_name === "B2.pkl" ? { ...item, availability: "missing" } : item))
      return success({ items, total: items.length, page: 1, page_size: 100 })
    }
    if (request.method() === "POST" && path === "/training/validation") {
      validationRequest = request.postDataJSON() as Record<string, unknown>
      return success({
        valid: true,
        config: {},
        split: { dataset: "实验数据集", train: [], val: [], test: [] },
        split_text: JSON.stringify({ dataset: "实验数据集", train: [], val: [], test: [] }),
        split_id: splitId,
        split_version: 1,
        receipt: { execution_supported: true, signature: "fixture" },
        execution_supported: true,
        limitations: [],
      })
    }
    if (request.method() === "POST" && path === "/validated-experiments") {
      const body = request.postDataJSON() as Record<string, unknown>
      experiment = {
        id: experimentId,
        name: body.name,
        state: "draft",
        revision: 1,
        version: 1,
        requested_device: "auto",
        resolved_device: null,
        actual_device: null,
        actual_gpu_uuid: null,
        experiment_id: experimentId,
        config_text: body.config_text,
        split_text: body.split_text,
        split_id: splitId,
        split_version: 1,
        config_sha256: "config-hash",
        split_sha256: "split-hash",
        config: {},
        split: {},
        split_counts: { train: 3, val: 1, test: 1 },
        receipt: { execution_supported: true, signature: "fixture" },
        provider_commit: "provider-commit",
        created_at: now,
      }
      return success(experiment, 201)
    }
    if (request.method() === "POST" && path === `/validated-experiments/${experimentId}/submit`) {
      submitted = true
      experiment = { ...experiment, state: "queued" }
      return success(experiment, 202)
    }
    if (request.method() === "GET" && path === `/validated-experiments/${experimentId}`) {
      return success(experiment)
    }
    if (request.method() === "GET" && path === `/validated-experiments/${experimentId}/status`) {
      return success({
        id: experimentId,
        state: submitted ? "queued" : "draft",
        revision: 1,
        resolved_device: null,
        actual_device: null,
        actual_gpu_uuid: null,
      })
    }
    if (request.method() === "GET" && path === `/experiments/${experimentId}/artifacts`) {
      return success([])
    }
    if (request.method() === "GET" && path === `/experiments/${experimentId}/logs`) {
      return success({
        stream: "console",
        text: "",
        next_cursor: "0",
        eof: false,
        state: submitted ? "queued" : "draft",
      })
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
    })
  })

  await page.goto("/data")
  const themeRoot = page.locator('[data-component="ThemeProvider"]')
  await page.setViewportSize({ width: 700, height: 900 })
  await page.getByRole("button", { name: "外观" }).click()
  await page.getByText("深色主题", { exact: true }).click()
  await expect(themeRoot).toHaveAttribute("data-color-mode", "dark")
  await expect(page.locator(".workbench")).toHaveCSS("background-color", "rgb(13, 17, 23)")
  await page.reload()
  await expect(themeRoot).toHaveAttribute("data-color-mode", "dark")
  await page.getByRole("button", { name: "外观" }).click()
  await page.getByText("浅色主题", { exact: true }).click()
  await expect(themeRoot).toHaveAttribute("data-color-mode", "light")
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByText("电池实验与数据管理", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "电池与数据集" })).toBeVisible()
  await page.getByRole("button", { name: "打开 CALCE" }).click()
  const firstFile = page.getByRole("button", { name: "预览 B1.pkl" })
  // With two columns the first and third files share a column, skipping the second.
  await page.setViewportSize({ width: 600, height: 900 })
  const thirdFile = page.getByRole("button", { name: "预览 B3.pkl" })
  const firstBox = await firstFile.boundingBox()
  const thirdBox = await thirdFile.boundingBox()
  if (!firstBox || !thirdBox) throw new Error("Battery file items are not visible")
  await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(thirdBox.x + thirdBox.width + 40, thirdBox.y + thirdBox.height / 2, { steps: 6 })
  await expect(page.locator(".file-marquee")).toBeVisible()
  await page.mouse.move(thirdBox.x + thirdBox.width / 2 + 8, thirdBox.y + thirdBox.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByRole("checkbox", { name: "选择 B1.pkl" })).toBeChecked()
  await expect(page.getByRole("checkbox", { name: "选择 B2.pkl" })).not.toBeChecked()
  await expect(page.getByRole("checkbox", { name: "选择 B3.pkl" })).toBeChecked()
  await expect(page.getByRole("checkbox", { name: "选择 B4.pkl" })).not.toBeChecked()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await firstFile.click()
  const preview = page.getByRole("dialog", { name: "B1.pkl" })
  await expect(preview.getByRole("region", { name: "电池概要" })).toContainText("624")
  await expect(preview.getByRole("heading", { name: "容量轨迹" })).toBeVisible()
  await expect(preview.getByRole("link", { name: "打开详情页" })).toHaveAttribute(
    "href",
    `/battery-detail?battery=${batteries[0].id}`,
  )
  await page.keyboard.press("Escape")
  await expect(page.getByRole("checkbox", { name: "选择 B1.pkl" })).toBeChecked()
  await page.getByRole("button", { name: "全部文件夹" }).click()
  await expect(page.getByText("已选 2 / 10")).toBeVisible()
  await page.getByRole("button", { name: "打开 CALCE" }).click()
  await page.getByRole("button", { name: "清空", exact: true }).click()
  await page.getByRole("button", { name: "列表", exact: true }).click()
  for (const name of ["B1.pkl", "B2.pkl", "B3.pkl", "B4.pkl", "B5.pkl"]) {
    const checkbox = page.getByRole("checkbox", { name: `选择 ${name}` })
    await checkbox.check()
    await expect(checkbox).toBeChecked()
  }
  await page.getByRole("button", { name: "创建数据集", exact: true }).click()

  await expect(page.getByRole("heading", { name: "新建数据集" })).toBeVisible()
  await page.getByRole("button", { name: "预览划分" }).click()
  await expect(page.getByRole("textbox", { name: "数据集名称" })).toHaveValue("实验数据集")
  await page.getByRole("button", { name: "保存数据集" }).click()
  await expect(page.getByRole("heading", { name: "实验数据集" })).toBeVisible()
  await page.getByRole("button", { name: "查看电池成员" }).click()
  // The detail opens on 全部; one selection drives statistics and members.
  await expect(page.getByRole("button", { name: /全部/ })).toHaveAttribute("aria-pressed", "true")
  const missingMember = page.getByRole("row").filter({ hasText: "B2.pkl" })
  await expect(missingMember).toContainText("文件不存在")
  await expect(missingMember).toHaveClass(/is-missing/)
  await page.getByRole("textbox", { name: "搜索电池成员" }).fill("B2")
  await expect(missingMember).toBeVisible()
  await page.getByRole("textbox", { name: "搜索电池成员" }).fill("B1")
  await expect(missingMember).toHaveCount(0)
  await page.getByRole("button", { name: "用于新实验" }).click()

  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toBeEditable()
  await expect(page.getByRole("complementary", { name: "YAML 提示和检查" })).toHaveCount(0)
  await expect(editorContent(page)).toContainText(`id: ${splitId}`)
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await setYaml(
    page,
    [
      "batteryland:",
      "  name: 实验数据集 实验",
      "  split:",
      `    id: ${splitId}`,
      "    version: 1",
      "mate:",
      "  seed: 42",
      "  experiment: workbench",
      "  device: auto",
      "  epochs: 100",
      "  lr: 0.0001",
      "task:",
      "  type: BatteryLifeRun",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: 实验数据集",
      "    eval_cycle_max: 100",
      "model:",
      "  type: CPMLP",
      "  params:",
      "    d_ff: 256",
      "validate:",
      "  type: batteryLifeValidate",
      "  params:",
      "    used_metric:",
      '      mape: "@mape"',
      "",
    ].join("\n"),
  )
  await expect(page.getByText("服务端校验通过", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "保存草稿" })).toBeEnabled()
  await page.getByRole("button", { name: "保存草稿" }).click()
  await expect(page.getByRole("heading", { name: "实验数据集 实验" })).toBeVisible()
  await expect(page.getByText("待提交")).toBeVisible()
  await page.getByRole("button", { name: "提交训练" }).click()
  await expect(page.getByText("排队中")).toBeVisible()

  expect(previewRequest.logical_dataset_id).toBeUndefined()
  expect(previewRequest.source_selections).toHaveLength(1)
  expect((previewRequest.source_selections as { battery_ids: string[] }[])[0].battery_ids).toHaveLength(5)
  expect(validationRequest.split_id).toBe(splitId)
  const configText = String(validationRequest.config_text)
  expect(configText).toContain("batteryland:")
  expect(configText).toContain("split:")
  expect(configText).toContain("BatteryLifeDatasetFactory")
  expect(configText).toContain("eval_cycle_max: 100")
  expect(configText).toContain("used_metric:")
  expect(configText).not.toContain("split_file")
  expect(submitted).toBe(true)

  await page.goto("/splits")
  await page.getByRole("button", { name: "导入 JSON" }).click()
  await page.locator('input[type="file"]').setInputFiles({
    name: "baseline.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        dataset: "Imported baseline",
        train: ["B1.pkl", "B2.pkl", "B3.pkl"],
        val: ["B4.pkl"],
        test: ["B5.pkl"],
      }),
    ),
  })
  await expect(page.getByText("所有成员已唯一匹配，可以导入。", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "导入数据集", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Imported baseline" })).toBeVisible()
  await page.getByRole("button", { name: "编辑数据集", exact: true }).click()
  await expect(page.getByRole("heading", { name: "编辑数据集" })).toBeVisible()
  await page.getByRole("button", { name: "预览划分" }).click()
  await page.getByRole("button", { name: "保存新版本" }).click()
  // The dataset dialog is a modal: the background list leaves the accessibility tree.
  await expect(page.getByRole("dialog").getByText("v2", { exact: true })).toBeVisible()
  await page.goto(`/splits?open=${problematicSplitId}`)
  await expect(page.getByRole("heading", { name: "Incomplete built-in dataset" })).toBeVisible()
  await page.getByRole("button", { name: "查看电池成员" }).click()
  await expect(page.getByText("MISSING.pkl", { exact: true })).toBeVisible()
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible()
  await page.goto("/splits")
  const splitActions = page.locator(".split-actions")
  await expect(splitActions.getByRole("button", { name: "导入 JSON" })).toBeVisible()
  await expect(page.getByRole("link", { name: "新建数据集" }).first()).toBeVisible()

  await page.goto("/components")
  await expect(page.getByRole("tab")).toHaveCount(9)
  await expect(page.getByRole("tabpanel")).toHaveCount(1)
  await expect(page.locator(".component-item")).toHaveCount(1)
  await page.getByRole("tab", { name: /评估指标/ }).click()
  await expect(page.locator(".component-item")).toHaveCount(2)
  await expect(page.getByRole("tab", { name: /评估指标/ })).toHaveAttribute("aria-selected", "true")
})

test("imports YAML only after an explicit whole-document confirmation", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const success = successFor(route)
    if (request.method() === "GET" && path === "/training/config-schema") return success(defaultConfigSchema)
    if (request.method() === "GET" && path === "/components") return success(components)
    if (request.method() === "GET" && /^\/components\/[^/]+\/[^/]+\/schema$/.test(path)) {
      const [, , scope, type] = path.split("/")
      const component = components.find(
        (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
      )
      return success(component?.schema ?? { params: [], required: [], accepts_extra_params: true })
    }
    if (request.method() === "GET" && path === "/training/tasks") {
      return success([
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
      ])
    }
    if (request.method() === "GET" && path === "/scheduler/resources") return success([])
    if (request.method() === "GET" && path === "/splits") {
      return success({
        items: [
          {
            id: splitId,
            name: "Three batteries",
            sources: [{ source_id: sourceId, source_revision: 1, root_alias: "battery_life" }],
            origin: "created",
            source_ref: null,
            read_only: false,
            execution_ready: true,
            resolution: { matched: 5, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
            revision: 1,
            head_version: 1,
            version: 3,
            counts: { train: 3, val: 1, test: 1 },
            payload: null,
            statistics: null,
            created_at: now,
          },
        ],
        total: 1,
        page: 1,
        page_size: 100,
      })
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: `Unmocked ${request.method()} ${path}` }),
    })
  })

  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toBeEditable()
  await expect(editorContent(page)).toContainText(`id: ${splitId}`)
  await expect(page.getByRole("combobox")).toHaveCount(0)

  await page.getByLabel("导入 YAML 配置").setInputFiles({
    name: "evaluate.yaml",
    mimeType: "application/yaml",
    buffer: Buffer.from(
      [
        "mate:",
        "  seed: 9",
        "  device: auto",
        "task:",
        "  type: BatteryLifeFinetune",
        "datafactory:",
        "  type: BatteryLifeDatasetFactory",
        "  params:",
        "    dataset: Three batteries",
        "",
      ].join("\n"),
    ),
  })
  await expect(page.getByText(/导入 evaluate.yaml/)).toBeVisible()
  await expect(page.getByText("将整份替换当前 YAML")).toBeVisible()
  await page.getByRole("button", { name: "替换 YAML", exact: true }).click()
  await expect(editorContent(page)).toContainText("BatteryLifeFinetune")
  await expect(editorContent(page)).toContainText("seed: 9")
  await expect(editorContent(page)).not.toContainText("batteryland:")
  await expect(page.getByRole("combobox")).toHaveCount(0)
})
