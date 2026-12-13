import { expect, type Route, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"
import { editorContent, setYaml } from "./monaco"

const splitId = "22222222-2222-4222-8222-222222222222"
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

const roomSettings = {
  expected_clients: 2,
  rounds: 2,
  local_epochs: 1,
  strategy: { name: "fedavg", parameters: {} },
}

const tasks = [
  { type: "BatteryLifeRun", kind: "train", requires_checkpoint: false, evaluation_only: false, schema: {} },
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
                name: { type: "string" },
                parameters: { type: "object" },
              },
            },
            rounds: { type: "integer", minimum: 1 },
            local_epochs: { type: "integer", minimum: 1 },
            expected_clients: { type: "integer", minimum: 2 },
          },
        },
      },
    },
    federated: { runner: "federated", strategies: [] },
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
  config_sha256: "a",
  split_sha256: "b",
  config: {},
  split: {},
  split_counts: { train: 30, val: 6, test: 6 },
  created_at: now,
  updated_at: now,
}

function draft(name = "CALCE 实验"): string {
  return [
    "batteryland:",
    `  name: ${name}`,
    "  split:",
    `    id: ${splitId}`,
    "    version: 3",
    "mate:",
    "  seed: 42",
    "  experiment: calce",
    "  device: auto",
    "task:",
    "  type: BatteryLifeRun",
    "model:",
    "  type: CPMLP",
    "  params:",
    "    d_ff: 256",
    "    d_model: 128",
    "    charge_discharge_length: 300",
    "    early_cycle_threshold: 100",
    "    dropout: 0",
    "    e_layers: 4",
    "    d_layers: 2",
    "",
  ].join("\n")
}

const editorOptions = {
  tasks,
  components: [],
  split,
  splitId,
  extraRoutes: async (route: Route, path: string, method: string) => {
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
  await page.goto("/experiments/new")
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await yaml.waitFor()
  await setYaml(page, draft())
  await expect(page.getByText("未保存修改")).toBeVisible()

  await page.getByRole("link", { name: "实验", exact: true }).first().click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(page.getByText("当前配置还没有保存")).toBeVisible()
  await dialog.getByRole("button", { name: "继续编辑" }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/experiments\/new/)

  await page.getByRole("link", { name: "实验", exact: true }).first().click()
  await page.getByRole("dialog").getByRole("button", { name: "放弃修改并离开" }).click()
  await expect(page).toHaveURL(/\/experiments$/)
})

test("imports a YAML file only after an explicit whole-document confirmation", async ({ page }) => {
  await mockEditor(page, editorOptions)
  await page.goto("/experiments/new")
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await yaml.waitFor()
  await expect(editorContent(page)).toContainText('name: ""')

  const imported = [
    "mate:",
    "  seed: 9",
    "  experiment: imported",
    "task:",
    "  type: BatteryLifeRun",
    "",
  ].join("\n")
  const fileInput = page.getByLabel("导入 YAML 配置")
  await fileInput.setInputFiles({
    name: "provider-only.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from(imported, "utf-8"),
  })
  await expect(page.getByText("导入 provider-only.yaml？")).toBeVisible()
  await expect(page.getByText("将整份替换当前 YAML")).toBeVisible()
  await expect(page.getByText(/名称：未填写/)).toBeVisible()
  await page.getByRole("button", { name: "取消", exact: true }).click()
  await expect(editorContent(page)).toContainText('name: ""')

  await fileInput.setInputFiles({
    name: "provider-only.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from(imported, "utf-8"),
  })
  await page.getByRole("button", { name: "替换 YAML", exact: true }).click()
  await expect(editorContent(page)).toContainText("seed: 9")
  await expect(editorContent(page)).not.toContainText("batteryland:")
})

test("debounces automatic validation and saves only the exact validated text", async ({ page }) => {
  const state = await mockEditor(page, editorOptions)
  await page.goto("/experiments/new")
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await yaml.waitFor()
  await setYaml(page, draft())
  await expect.poll(() => state.validateBodies.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  await expect(page.getByText("服务端校验通过")).toBeVisible()
  const validateBody = state.validateBodies.at(-1)
  expect(validateBody?.config_text).toBe(draft())
  expect(validateBody?.split_id).toBe(splitId)
  expect(validateBody?.split_version).toBe(3)

  await page.getByRole("button", { name: "保存草稿", exact: true }).click()
  await expect(page).toHaveURL(/\/experiments\/exp-new$/)
  await expect(page.getByText("待提交")).toBeVisible()
})

test("applies split, task and checkpoint deep links as insertions into the untouched skeleton", async ({
  page,
}) => {
  await mockEditor(page, editorOptions)
  await page.goto(`/experiments/new?split=${splitId}&task=finetune&checkpoint=${checkpointId}`)
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await yaml.waitFor()
  await expect(editorContent(page)).toContainText(`id: ${splitId}`)
  await expect(editorContent(page)).toContainText("version: 3")
  await expect(editorContent(page)).toContainText("type: BatteryLifeFinetune")
  await expect(editorContent(page)).toContainText(`checkpoint: ${checkpointId}`)
  await expect(editorContent(page)).toContainText('name: ""')
  await expect(editorContent(page)).not.toContainText("model:")
})

test("shows one retry line when the template experiment is missing", async ({ page }) => {
  await mockEditor(page, {
    ...editorOptions,
    validations: [
      {
        valid: true,
        execution_supported: true,
        split: {},
        split_text: "",
        split_id: null,
        split_version: null,
        federated: roomSettings,
        receipt: { execution_supported: true },
        limitations: [],
        checkpoint: null,
      },
    ],
    extraRoutes: async (route: Route, path: string, method: string) => {
      if (method === "GET" && path === "/validated-experiments/missing-template") {
        await route.fulfill({ status: 404, contentType: "application/json", body: "{}" })
        return true
      }
      return editorOptions.extraRoutes(route, path, method)
    },
  })
  await page.goto("/experiments/new?template=missing-template")
  await expect(page.getByText("模板实验暂不可用", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible()
  await expect(page.getByRole("textbox", { name: "YAML 配置编辑器" })).toHaveCount(0)
})

test("loads a new experiment from ?template and never edits the original", async ({ page }) => {
  const templateId = "template-experiment"
  const copyId = "exp-from-template"
  const templateText = [
    "batteryland:",
    '  name: "模板实验"',
    "  federated:",
    "    strategy:",
    "      name: fedavg",
    "      parameters: {}",
    "    rounds: 2",
    "    local_epochs: 1",
    "    expected_clients: 2",
    "mate:",
    "  seed: 42",
    "  experiment: templated",
    "  device: auto",
    "task:",
    "  type: BatteryLifeFederated",
    "",
  ].join("\n")
  const template = {
    ...savedExperiment,
    id: templateId,
    name: "模板实验",
    config_text: templateText,
    split_id: null,
    split_version: null,
    split_counts: {},
    federated: roomSettings,
  }
  const copy = {
    ...savedExperiment,
    id: copyId,
    name: "模板实验",
    config_text: templateText,
    split_id: null,
    split_version: null,
    split_counts: {},
    federated: roomSettings,
  }
  const captured: { creation: Record<string, unknown> | null } = { creation: null }
  const updates: Array<{ id: string; body: Record<string, unknown> }> = []

  await mockEditor(page, {
    ...editorOptions,
    validations: [
      {
        valid: true,
        execution_supported: true,
        split: {},
        split_text: "",
        split_id: null,
        split_version: null,
        federated: roomSettings,
        receipt: { execution_supported: true },
        limitations: [],
        checkpoint: null,
      },
    ],
    extraRoutes: async (route: Route, path: string, method: string) => {
      if (method === "GET" && path === `/validated-experiments/${templateId}`) {
        await route.fulfill(envelope(template))
        return true
      }
      if (method === "PUT" && path === `/validated-experiments/${templateId}`) {
        updates.push({ id: templateId, body: route.request().postDataJSON() as Record<string, unknown> })
        await route.fulfill(envelope(template))
        return true
      }
      if (method === "POST" && path === "/validated-experiments") {
        captured.creation = route.request().postDataJSON() as Record<string, unknown>
        await route.fulfill(envelope(copy, 201))
        return true
      }
      if (method === "GET" && path === `/validated-experiments/${copyId}`) {
        await route.fulfill(envelope(copy))
        return true
      }
      if (method === "GET" && path === `/validated-experiments/${copyId}/status`) {
        await route.fulfill(envelope({ state: "draft", revision: 1 }))
        return true
      }
      if (method === "GET" && path === `/experiments/${copyId}/artifacts`) {
        await route.fulfill(envelope([]))
        return true
      }
      if (method === "GET" && path === `/validated-experiments/${copyId}/federated-clients`) {
        await route.fulfill(
          envelope({ room: null, join_allowed: false, join_blocked_reason: null, clients: [] }),
        )
        return true
      }
      return editorOptions.extraRoutes(route, path, method)
    },
  })

  await page.goto(
    `/experiments/new?template=${templateId}&split=${splitId}&checkpoint=${checkpointId}&task=finetune`,
  )
  await expect(page).toHaveTitle("新建联邦实验 · BatteryLand")
  await expect(page.getByRole("link", { name: "返回联邦实验" })).toHaveAttribute(
    "href",
    "/federated/experiments",
  )
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await yaml.waitFor()
  await expect(editorContent(page)).toContainText('name: "模板实验"')
  await expect(editorContent(page)).toContainText("federated:")
  await expect(editorContent(page)).toContainText("expected_clients: 2")
  await expect(editorContent(page)).toContainText("type: BatteryLifeFederated")
  await expect(editorContent(page)).not.toContainText(`id: ${splitId}`)
  await expect(editorContent(page)).not.toContainText("checkpoint:")
  await expect(editorContent(page)).not.toContainText("federated_split:")
  await expect(page.getByText("服务端校验通过", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "保存草稿", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/experiments/${copyId}$`))

  expect(captured.creation?.name).toBe("模板实验")
  expect(captured.creation?.config_text).toBe(templateText)
  // The server reads the room settings from the saved document itself.
  expect(Object.hasOwn(captured.creation ?? {}, "federated")).toBe(false)
  expect(captured.creation?.split_id ?? null).toBeNull()
  expect(Object.hasOwn(captured.creation ?? {}, "federated_split_id")).toBe(false)
  expect(updates).toHaveLength(0)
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
