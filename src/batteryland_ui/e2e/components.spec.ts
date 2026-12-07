import { expect, test } from "@playwright/test"

const splitId = "22222222-2222-4222-8222-222222222222"
const timestamp = "2026-12-05T10:00:00Z"

type CatalogComponent = {
  id: string
  provider_commit: string
  scope: string
  type: string
  source_hash: string | null
  origin: string
  state: string
  referenced_by: number
  resource_ref: string | null
  schema: Record<string, unknown> | null
}

function component(patch: Partial<CatalogComponent> & Pick<CatalogComponent, "id" | "scope" | "type">) {
  return {
    provider_commit: "provider-commit",
    source_hash: `${patch.type}-hash`,
    origin: "provider",
    state: "enabled",
    referenced_by: 0,
    resource_ref: `components/${patch.type}.py`,
    schema: { params: [] },
    ...patch,
  } satisfies CatalogComponent
}

function fixtureCatalog(): CatalogComponent[] {
  return [
    component({ id: "model-cpmlp", scope: "model", type: "CPMLP", referenced_by: 1 }),
    component({
      id: "model-higher",
      scope: "model",
      type: "HigherModel",
      origin: "uploaded",
      state: "disabled",
      referenced_by: 2,
    }),
    component({
      id: "hook-myhook",
      scope: "hook",
      type: "MyHook",
      origin: "uploaded",
      source_hash: "old-hash",
      resource_ref: "uploaded_components/MyHook.py",
    }),
    component({ id: "metric-mape", scope: "metric", type: "mape" }),
    component({ id: "model-old", scope: "model", type: "LegacyModel", state: "deleted", referenced_by: 3 }),
  ]
}

const split = {
  id: splitId,
  name: "Three batteries",
  version: 3,
  counts: { train: 2, val: 1, test: 1 },
  execution_ready: true,
}

function envelope(data: unknown, status = 200) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, message: "ok", data }),
  }
}

test("manages component state, source, update and deletion from the detail panel", async ({ page }) => {
  const catalog = fixtureCatalog()
  const requests: string[] = []

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const segments = path.split("/").filter(Boolean)
    const scope = segments[1] ?? ""
    const type = decodeURIComponent(segments[2] ?? "")
    const target = catalog.find((item) => item.scope === scope && item.type === type)

    if (request.method() === "GET" && path === "/components") {
      return route.fulfill(envelope(catalog))
    }
    if (request.method() === "GET" && path.endsWith("/schema")) {
      return route.fulfill(envelope({ params: [] }))
    }
    if (request.method() === "GET" && path.endsWith("/source")) {
      requests.push(`source:${type}`)
      return route.fulfill(
        envelope({
          scope,
          type,
          origin: target?.origin ?? "provider",
          state: target?.state ?? "enabled",
          file_name: `${type}.py`,
          source: `class ${type}:\n    pass\n`,
          source_hash: target?.source_hash ?? "hash",
        }),
      )
    }
    if (request.method() === "PATCH" && target) {
      const body = request.postDataJSON() as { state: "enabled" | "disabled" }
      target.state = body.state
      requests.push(`state:${type}:${body.state}`)
      return route.fulfill(envelope({ ...target }))
    }
    if (request.method() === "PUT" && target) {
      requests.push(`update:${type}`)
      target.source_hash = "new-hash"
      return route.fulfill(envelope({ ...target }))
    }
    if (request.method() === "DELETE" && target) {
      requests.push(`delete:${type}`)
      target.state = "deleted"
      return route.fulfill(envelope({ ...target }))
    }
    if (request.method() === "POST" && path.endsWith("/restore") && target) {
      requests.push(`restore:${type}`)
      target.state = "enabled"
      return route.fulfill(envelope({ ...target }))
    }
    return route.fulfill({ status: 404, body: `Unmocked ${request.method()} ${path}` })
  })

  await page.goto("/components")
  await expect(page.getByText("CPMLP", { exact: true })).toBeVisible()
  await expect(page.getByText("DeepPlatform").first()).toBeVisible()
  await expect(page.getByRole("button", { name: /HigherModel/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /HigherModel/ }).getByText("已上传")).toBeVisible()
  await expect(page.getByText("已禁用")).toBeVisible()
  await expect(page.getByText("被 2 个实验引用")).toBeVisible()
  await expect(page.getByText("LegacyModel")).toHaveCount(0)

  await page.getByRole("checkbox", { name: "显示已删除" }).check()
  await expect(page.getByText("LegacyModel")).toBeVisible()
  await expect(page.getByText("已删除", { exact: true })).toBeVisible()
  await page.getByRole("checkbox", { name: "显示已删除" }).uncheck()

  await page.getByRole("button", { name: /CPMLP/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "CPMLP" })).toBeVisible()
  await dialog.getByRole("button", { name: "查看源码" }).click()
  await expect(dialog.getByText("CPMLP.py · CPMLP-hash")).toBeVisible()
  await expect(dialog.locator(".cm-content")).toContainText("class CPMLP")
  await dialog.getByRole("button", { name: "下载源码" }).click()
  await dialog.getByRole("button", { name: "返回组件详情" }).click()

  await dialog.getByRole("button", { name: "禁用" }).click()
  await expect(dialog.getByRole("button", { name: "启用" })).toBeVisible()
  await dialog.getByRole("button", { name: "启用" }).click()
  await expect(dialog.getByRole("button", { name: "禁用" })).toBeVisible()
  await page.getByRole("button", { name: "关闭" }).click()

  await page.getByRole("tab", { name: /钩子/ }).click()
  await page.getByRole("button", { name: /MyHook/ }).click()
  await dialog.getByRole("button", { name: "更新源码" }).click()
  await expect(dialog.getByText(/当前源码哈希/)).toBeVisible()
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "my_hook.py",
    mimeType: "text/x-python",
    buffer: Buffer.from("class MyHook:\n    pass\n"),
  })
  await dialog.getByRole("button", { name: "更新源码" }).click()
  await expect(dialog.getByText(/新的哈希/)).toBeVisible()
  await expect(dialog.getByText("new-hash").first()).toBeVisible()
  await dialog.getByRole("button", { name: "返回组件详情" }).click()

  await dialog.getByRole("button", { name: "删除" }).click()
  await expect(dialog.getByText(/无法恢复/)).toBeVisible()
  await dialog.getByRole("button", { name: "删除组件" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole("button", { name: /MyHook/ })).toHaveCount(0)

  await page.getByRole("tab", { name: /模型/ }).click()
  await page.getByRole("button", { name: /CPMLP/ }).click()
  await dialog.getByRole("button", { name: "删除" }).click()
  await expect(dialog.getByText(/可在“显示已删除”中恢复/)).toBeVisible()
  await expect(dialog.getByText(/有 1 个已保存的实验草稿引用它/)).toBeVisible()
  await dialog.getByRole("button", { name: "删除组件" }).click()
  await expect(dialog.getByText("已删除", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "恢复" }).click()
  await expect(dialog.getByRole("button", { name: "禁用" })).toBeVisible()

  expect(requests).toContain("source:CPMLP")
  expect(requests).toContain("state:CPMLP:disabled")
  expect(requests).toContain("state:CPMLP:enabled")
  expect(requests).toContain("update:MyHook")
  expect(requests).toContain("delete:MyHook")
  expect(requests).toContain("delete:CPMLP")
  expect(requests).toContain("restore:CPMLP")
})

test("offers only enabled components and links lifecycle limitations to the library", async ({ page }) => {
  const catalog: CatalogComponent[] = [
    component({ id: "task-run", scope: "task", type: "BatteryLifeRun" }),
    component({
      id: "task-finetune",
      scope: "task",
      type: "BatteryLifeFinetune",
      state: "disabled",
    }),
    component({ id: "model-cpmlp", scope: "model", type: "CPMLP", state: "disabled", referenced_by: 1 }),
    component({
      id: "datafactory",
      scope: "datafactory",
      type: "BatteryLifeDatasetFactory",
      schema: {
        params: [
          {
            name: "eval_cycle_max",
            annotation: "int",
            required: true,
            has_default: false,
            configurable: true,
          },
        ],
      },
    }),
    component({ id: "runtime", scope: "runtime", type: "accelerator" }),
    component({ id: "optimizer-adam", scope: "optimizers", type: "adamBuilder" }),
    component({ id: "optimizer-sgd", scope: "optimizers", type: "SGD", state: "disabled" }),
    component({ id: "scheduler", scope: "schedulers", type: "oneCycleLRBuilder" }),
    component({ id: "loss", scope: "loss", type: "mse" }),
    component({ id: "metric-mape", scope: "metric", type: "mape" }),
    component({ id: "validate", scope: "validate", type: "batteryLifeValidate" }),
    component({ id: "earlystop", scope: "others", type: "earlystop" }),
  ]

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === "/components") return route.fulfill(envelope(catalog))
    if (request.method() === "GET" && path === "/training/tasks") {
      return route.fulfill(
        envelope([
          {
            type: "batteryliferun",
            kind: "train",
            requires_checkpoint: false,
            evaluation_only: false,
            schema: {},
          },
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
        ]),
      )
    }
    if (request.method() === "GET" && path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    if (request.method() === "GET" && path === "/scheduler/resources") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path.endsWith("/schema")) {
      return route.fulfill(envelope({ params: [] }))
    }
    if (request.method() === "GET" && path === `/splits/${splitId}`) return route.fulfill(envelope(split))
    if (request.method() === "POST" && path === "/training/validation") {
      return route.fulfill(
        envelope({
          valid: false,
          config: {},
          split: {},
          split_text: "{}",
          split_id: splitId,
          split_version: 3,
          receipt: {},
          execution_supported: false,
          limitations: ["component_disabled", "component_deleted"],
          limitation_details: [
            { code: "component_disabled", message: "backend text", scope: "model", type: "CPMLP" },
            { code: "component_deleted", message: "backend text", scope: "metric", type: "mape" },
          ],
          checkpoint: null,
          checkpoint_id: null,
          created_at: timestamp,
        }),
      )
    }
    return route.fulfill({ status: 404, body: `Unmocked ${request.method()} ${path}` })
  })

  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByLabel("实验名称")).toHaveValue("Three batteries 实验")

  await page.getByRole("button", { name: "任务", exact: true }).click()
  const taskType = page.getByRole("combobox", { name: "任务类型" })
  await expect(taskType.locator("option", { hasText: "微调" })).toHaveCount(1)

  await page.getByRole("button", { name: "模型" }).click()
  const modelType = page.getByRole("combobox", { name: "组件类型", exact: true })
  await expect(modelType).toHaveValue("CPMLP")
  await expect(modelType.locator("option", { hasText: "CPMLP（已禁用，参数原样保留）" })).toHaveCount(1)

  await page.getByRole("button", { name: "优化器" }).click()
  const optimizerType = page.getByRole("combobox", { name: "组件类型", exact: true })
  await expect(optimizerType.locator("option", { hasText: "SGD" })).toHaveCount(0)
  await expect(optimizerType.locator("option", { hasText: "adamBuilder" })).toHaveCount(1)

  await page.getByRole("button", { name: "校验配置" }).click()
  await expect(page.getByText("配置未通过校验")).toBeVisible()
  await expect(page.getByText("组件 模型 CPMLP 已禁用。")).toBeVisible()
  await expect(page.getByText("组件 评估指标 mape 已删除。")).toBeVisible()
  await expect(page.getByRole("link", { name: "前往组件库启用" })).toHaveAttribute("href", "/components")
  await expect(page.getByRole("link", { name: "前往组件库恢复" })).toHaveAttribute("href", "/components")
  await expect(page.getByRole("button", { name: "保存草稿" })).toBeDisabled()
})
