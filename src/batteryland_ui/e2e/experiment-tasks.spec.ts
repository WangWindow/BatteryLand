import { expect, test } from "@playwright/test"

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
    type: "lpft",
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
  { type: "mytask", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
]

function envelope(data: unknown, status = 200) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, message: "ok", data }),
  }
}

async function mockEditor(page: import("@playwright/test").Page, taskList: unknown) {
  let validationBody: Record<string, unknown> = {}
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === "/training/tasks") return route.fulfill(envelope(taskList))
    if (request.method() === "GET" && path === "/components") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/scheduler/resources") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    if (request.method() === "POST" && path === "/training/validation") {
      validationBody = request.postDataJSON() as Record<string, unknown>
      return route.fulfill(
        envelope({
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
        }),
      )
    }
    return route.fulfill({ status: 404, body: `Unmocked ${request.method()} ${path}` })
  })
  return () => validationBody
}

test("drives task types, the LPFT draft and fine-tune presets from the training endpoint", async ({
  page,
}) => {
  const validation = await mockEditor(page, tasks)
  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  await page.getByRole("button", { name: "任务", exact: true }).click()

  const taskType = page.getByRole("combobox", { name: "任务类型" })
  await expect(taskType).toHaveValue("run")
  await expect(taskType.locator("option")).toHaveText(["训练", "微调", "LPFT 微调", "评估", "mytask"])
  await expect(page.getByText("任务类型列表加载失败，已使用标准任务。")).toHaveCount(0)

  await taskType.selectOption({ value: "lpft" })
  await expect(taskType).toHaveValue("lpft")
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
  await expect(page.getByText("需选择权重")).toBeVisible()
  await expect(page.getByRole("combobox", { name: "微调方式" })).toHaveCount(0)

  await page.getByRole("button", { name: "校验配置" }).click()
  await expect.poll(() => String(validation().config_text ?? "")).toContain("type: lpft")
  expect(String(validation().config_text)).toContain("lp_epochs: 10")
  expect(String(validation().config_text)).toContain("optimizer_LP")
  expect(String(validation().config_text)).toContain("optimizer_FT")
  expect(String(validation().config_text)).toContain("scheduler_LP")
  expect(String(validation().config_text)).toContain("scheduler_FT")
  expect(String(validation().config_text)).toContain("early_stop_LP")
  expect(String(validation().config_text)).toContain("early_stop_FT")
  expect(String(validation().config_text)).toContain("used_parameters: ALL")

  await taskType.selectOption({ value: "finetune" })
  await expect(taskType).toHaveValue("finetune")
  const mode = page.getByRole("combobox", { name: "微调方式" })
  await expect(mode).toHaveValue("standard")
  await expect(page.getByText("教师为「源模型」所选权重。")).toHaveCount(0)

  await mode.selectOption({ value: "knowledge" })
  await expect(page.getByText("教师为「源模型」所选权重。")).toBeVisible()
  await page.getByRole("button", { name: "校验配置" }).click()
  await expect.poll(() => String(validation().config_text ?? "")).toContain("type: KDRegularization")
  expect(String(validation().config_text)).toContain("teacher_capture")
  expect(String(validation().config_text)).toContain("feature_layers:")

  await mode.selectOption({ value: "l2sp" })
  await page.getByRole("button", { name: "校验配置" }).click()
  await expect.poll(() => String(validation().config_text ?? "")).toContain("type: L2SP")
  expect(String(validation().config_text)).not.toContain("teacher_capture")
  expect(String(validation().config_text)).toContain("lambda_sp: 0.1")

  await mode.selectOption({ value: "standard" })
  await page.getByRole("button", { name: "校验配置" }).click()
  await expect.poll(() => String(validation().config_text ?? "")).toContain("loss:\n  type: mse")
  expect(String(validation().config_text)).not.toContain("KDRegularization")
  expect(String(validation().config_text)).not.toContain("L2SP")

  await taskType.selectOption({ value: "lpft" })
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
  await expect(page.getByRole("combobox", { name: "微调方式" })).toHaveCount(0)
})

test("keeps the standard tasks usable when the training endpoint fails", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    if (request.method() === "GET" && path === "/training/tasks") {
      return route.fulfill({ status: 404, body: "unavailable" })
    }
    if (request.method() === "GET" && path === "/components") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/scheduler/resources") return route.fulfill(envelope([]))
    if (request.method() === "GET" && path === "/splits") {
      return route.fulfill(envelope({ items: [split], total: 1, page: 1, page_size: 100 }))
    }
    return route.fulfill({ status: 404, body: `Unmocked ${request.method()} ${path}` })
  })

  await page.goto(`/experiments/new?split=${splitId}`)
  await expect(page.getByRole("heading", { name: "新建实验" })).toBeVisible()
  await page.getByRole("button", { name: "任务", exact: true }).click()
  await expect(page.getByText("任务类型列表加载失败，已使用标准任务。")).toHaveCount(1)
  const taskType = page.getByRole("combobox", { name: "任务类型" })
  await expect(taskType.locator("option")).toHaveText(["训练", "微调", "评估"])
  await taskType.selectOption({ value: "finetune" })
  await expect(page.getByRole("button", { name: "选择源模型" })).toBeVisible()
  await expect(page.getByText("需选择权重")).toBeVisible()
})
