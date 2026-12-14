import { expect, type Page, type Route, test } from "@playwright/test"
import { defaultConfigSchema, envelope } from "./fixtures"
import { editorContent, setYaml, yamlEditor } from "./monaco"

const now = "2026-12-13T10:00:00Z"
const experimentId = "experiment-fed"
const artifactId = "artifact-fed-clients"

const roomSettings = {
  expected_clients: 2,
  rounds: 2,
  local_epochs: 1,
  strategy: { name: "fedavg", parameters: {} },
}

const roomSettingsSchema = {
  title: "服务端房间设置",
  type: "object",
  required: ["strategy", "rounds", "local_epochs", "expected_clients"],
  additionalProperties: false,
  properties: {
    strategy: {
      title: "聚合策略",
      description: "由服务端执行的聚合策略；客户端加入时会收到。",
      type: "object",
      required: ["name", "parameters"],
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "聚合策略名称。" },
        parameters: { type: "object", description: "聚合策略参数。" },
      },
    },
    rounds: { type: "integer", minimum: 1, description: "联邦轮数。" },
    local_epochs: { type: "integer", minimum: 1, description: "每轮本地训练轮数。" },
    expected_clients: { type: "integer", minimum: 2, description: "需要加入的客户端数量。" },
  },
}

const federatedEnvelope = {
  title: "BatteryLand 实验信封",
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: {
    name: { type: "string", description: "实验名称。" },
    federated: roomSettingsSchema,
    checkpoint: { type: "string", description: "源模型权重 ID。" },
  },
}

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { type: "object", properties: {}, required: [], accepts_extra_params: false },
    federated: null,
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: { type: "object", properties: {}, required: [], accepts_extra_params: false },
    envelope: federatedEnvelope,
    federated: {
      runner: "deeplatform/federated-runner/v1",
      strategies: [
        {
          name: "fedavg",
          description: "按样本数加权平均模型。",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
        {
          name: "fedprox",
          description: "本地训练时加入近端项。",
          parameters: {
            type: "object",
            properties: { mu: { type: "number", minimum: 0, description: "近端项强度。" } },
            required: ["mu"],
            additionalProperties: false,
          },
        },
      ],
    },
  },
]

const datasets = [
  {
    id: "split-calce",
    name: "CALCE",
    sources: [],
    origin: "created",
    source_ref: null,
    read_only: false,
    execution_ready: true,
    resolution: { matched: 8, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
    revision: 1,
    head_version: 3,
    version: 3,
    counts: { train: 8, val: 2, test: 2 },
    payload: null,
    statistics: null,
    created_at: now,
  },
  {
    id: "split-matr",
    name: "MATR",
    sources: [],
    origin: "created",
    source_ref: null,
    read_only: false,
    execution_ready: true,
    resolution: { matched: 6, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
    revision: 1,
    head_version: 1,
    version: 1,
    counts: { train: 6, val: 1, test: 1 },
    payload: null,
    statistics: null,
    created_at: now,
  },
]

const configText = [
  "batteryland:",
  "  name: 联邦演示 实验",
  "  federated:",
  "    strategy:",
  "      name: fedavg",
  "      parameters: {}",
  "    rounds: 2",
  "    local_epochs: 1",
  "    expected_clients: 2",
  "mate:",
  "  seed: 42",
  "  experiment: fed",
  "  device: auto",
  "task:",
  "  type: BatteryLifeFederated",
  "",
].join("\n")

type Client = {
  name: string
  dataset: { id: string; version: number; name: string }
  status: string
  detail: string | null
}

type RunState = {
  experimentState: string
  started: boolean
  roomStatus: "waiting" | "training" | "completed"
  clients: Client[]
  validations: Array<Record<string, unknown>>
  creations: Array<Record<string, unknown>>
  joins: Array<Record<string, unknown>>
}

function experiment(state: string) {
  return {
    id: experimentId,
    experiment_id: experimentId,
    name: "联邦演示 实验",
    state,
    revision: 1,
    version: 1,
    requested_device: null,
    resolved_device: null,
    actual_device: null,
    actual_gpu_uuid: null,
    config_text: configText,
    split_text: JSON.stringify({}),
    split_id: null,
    split_version: null,
    config: { task: { type: "BatteryLifeFederated" } },
    split: {},
    split_counts: {},
    receipt: { execution_supported: true },
    provider_commit: "commit",
    checkpoint_id: null,
    created_at: now,
    federated: roomSettings,
  }
}

const clientsFile = {
  selection_rule: "last_round",
  best_round: null,
  last_round: 2,
  rounds: {
    best: null,
    last: {
      round: 2,
      clients: [
        {
          name: "客户端1",
          samples: 8,
          train: { loss: 0.42 },
          evaluation: { validation: { mape: 0.31 }, test: { mape: 0.29 } },
        },
        {
          name: "客户端2",
          samples: 6,
          train: { loss: 0.5 },
          evaluation: {},
        },
      ],
    },
  },
}

const roundMetrics = [
  {
    stage: "validation",
    name: "mape",
    epoch: 1,
    granularity: "epoch",
    value: 0.33,
    unit: "ratio",
  },
  {
    stage: "validation",
    name: "mape",
    epoch: 2,
    granularity: "epoch",
    value: 0.31,
    unit: "ratio",
  },
  {
    stage: "test",
    name: "mape",
    epoch: 2,
    granularity: "epoch",
    value: 0.29,
    unit: "ratio",
  },
]

async function mockFederated(page: Page): Promise<RunState> {
  const state: RunState = {
    experimentState: "draft",
    started: false,
    roomStatus: "waiting",
    clients: [],
    validations: [],
    creations: [],
    joins: [],
  }

  function room() {
    if (!state.started) {
      return { room: null, join_allowed: false, join_blocked_reason: null, clients: [], rounds: [] }
    }
    const active = state.roomStatus === "training"
    const joined = state.clients.length
    const completed = state.roomStatus === "completed"
    const rounds = Array.from({ length: completed ? 2 : active ? 1 : 0 }, (_, index) => ({
      round: index + 1,
      train: { loss: 0.6 - index * 0.1 },
      validation: { mape: 0.38 },
      test: { mape: 0.35 },
    }))
    return {
      rounds,
      room: {
        id: "room-1",
        name: "联邦演示 实验",
        ...roomSettings,
        status: state.roomStatus,
        joined,
        completed_rounds: rounds.length,
        error: null,
      },
      join_allowed: state.roomStatus === "waiting" && joined < 2,
      join_blocked_reason:
        state.roomStatus === "waiting"
          ? joined >= 2
            ? "房间已满。"
            : null
          : state.roomStatus === "training"
            ? "训练已开始，不能再加入客户端。"
            : "训练已完成。",
      clients: state.clients.map((client, index) => ({
        ...client,
        rounds: rounds.map(({ round, train, validation, test }) => ({
          round,
          loss: train.loss,
          samples: index === 0 ? 8 : 6,
          validation,
          test,
          seconds: 1,
        })),
        final: completed ? { round: 2, validation: { mape: 0.31 }, test: { mape: 0.29 } } : null,
        status: state.roomStatus === "completed" ? "completed" : active ? "training" : "joining",
        detail: active ? "第 1 / 2 轮" : null,
      })),
    }
  }

  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const method = request.method()
    const success = (data: unknown, status = 200) => route.fulfill(envelope(data, status))

    if (method === "GET" && path === "/training/config-schema") {
      return success(defaultConfigSchema)
    }
    if (method === "GET" && path === "/training/tasks") return success(tasks)
    if (method === "GET" && path === "/validated-experiments") {
      return success({ items: [], total: 0, page: 1, page_size: 30 })
    }
    if (method === "GET" && path === "/federated/server") return success({ status: "stopped" })
    if (method === "GET" && path === "/components") return success([])
    if (method === "GET" && path === "/scheduler/resources") return success([])
    if (method === "GET" && path === "/splits") {
      return success({ items: datasets, total: datasets.length, page: 1, page_size: 100 })
    }
    if (method === "POST" && path === "/splits/merge/preview") {
      return success({ sources: datasets, counts: { all: 20 }, execution_ready: true })
    }
    if (method === "POST" && path === "/federated/server/start") {
      return success({ status: "running", rooms: [], error: null }, 202)
    }
    if (method === "POST" && path === "/federated/rooms") {
      state.creations.push(request.postDataJSON())
      state.experimentState = "running"
      state.started = true
      return success({ id: experimentId }, 202)
    }
    if (method === "POST" && path === "/training/validation") {
      state.validations.push(request.postDataJSON() as Record<string, unknown>)
      return success({
        valid: true,
        execution_supported: true,
        config: {},
        split: {},
        split_text: "",
        split_id: null,
        split_version: null,
        federated: roomSettings,
        receipt: { execution_supported: true },
        limitations: [],
        checkpoint: null,
      })
    }
    if (method === "POST" && path === "/validated-experiments") {
      state.creations.push(request.postDataJSON() as Record<string, unknown>)
      return success(experiment("draft"), 201)
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}`) {
      return success(experiment(state.experimentState))
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}/status`) {
      return success({
        id: experimentId,
        state: state.experimentState,
        revision: 1,
        resolved_device: null,
        actual_device: null,
        actual_gpu_uuid: null,
      })
    }
    if (method === "POST" && path === `/validated-experiments/${experimentId}/submit`) {
      state.experimentState = "queued"
      state.started = true
      return success(experiment("queued"))
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}/federated-clients`) {
      return success(room())
    }
    if (method === "POST" && path === `/validated-experiments/${experimentId}/federated-clients`) {
      const body = request.postDataJSON() as { name: string; split_id: string; split_version: number }
      state.joins.push(body as unknown as Record<string, unknown>)
      const dataset = datasets.find((item) => item.id === body.split_id)
      if (!dataset) return route.fulfill({ status: 404, body: "unknown dataset" })
      const client: Client = {
        name: body.name,
        dataset: { id: dataset.id, version: dataset.version, name: dataset.name },
        status: "preparing",
        detail: null,
      }
      state.clients.push(client)
      if (state.clients.length >= 2) state.roomStatus = "training"
      return success(client, 202)
    }
    if (method === "GET" && path === `/experiments/${experimentId}/artifacts`) {
      return success(
        state.experimentState === "succeeded"
          ? [
              {
                id: artifactId,
                experiment_id: experimentId,
                component_id: null,
                origin: "run",
                kind: "result",
                name: "federated_clients.json",
                sha256: null,
                size: 512,
                availability: "available",
                is_directory: false,
                created_at: now,
                path: "run-1/federated_clients.json",
              },
            ]
          : [],
      )
    }
    if (method === "GET" && path === `/experiments/${experimentId}/results`) {
      return success({
        available: true,
        version: 1,
        best_epoch: null,
        selection_rule: "last_round",
        selected_epoch: 2,
        reason: null,
        metrics: roundMetrics,
        predictions: [],
        sources: [],
        warnings: [],
      })
    }
    if (method === "GET" && path === `/experiments/${experimentId}/metrics`) {
      return success({ items: roundMetrics, total: roundMetrics.length, page: 1, page_size: 200 })
    }
    if (method === "GET" && path === `/experiments/${experimentId}/logs`) {
      return success({
        stream: new URL(request.url()).searchParams.get("stream") ?? "console",
        text: "",
        next_cursor: "cursor",
        eof: true,
        state: state.experimentState,
      })
    }
    if (method === "GET" && path === `/artifacts/${artifactId}/preview/text`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(clientsFile),
      })
    }
    return route.fulfill({ status: 404, body: `Unmocked ${method} ${path}` })
  })
  return state
}

test("demo keeps split versions out of the room and shows round weights and final scores", async ({
  page,
}) => {
  const state = await mockFederated(page)
  await page.goto("/federated/experiments")
  await page.getByRole("link", { name: "双客户端演示" }).click()
  await page.getByLabel("客户端 A 数据集划分").selectOption("split-calce")
  const second = page.getByLabel("客户端 B 数据集划分")
  await second.selectOption("split-calce")
  const start = page.getByRole("button", { name: "启动演示" })
  await expect(start).toBeDisabled()
  await second.selectOption("split-matr")
  await start.click()
  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  expect(state.creations).toHaveLength(1)
  expect(state.creations[0]).not.toHaveProperty("split_id")
  expect(state.creations[0].config_text).not.toMatch(/CALCE|MATR/)
  expect(state.joins).toEqual([
    { name: "客户端 A", split_id: "split-calce", split_version: 3 },
    { name: "客户端 B", split_id: "split-matr", split_version: 1 },
  ])
  const rounds = page.getByLabel("查看联邦轮次")
  await expect(rounds).toHaveValue("1")
  await expect(page.getByText("8 / 57.1%")).toBeVisible()
  state.roomStatus = "completed"
  state.experimentState = "succeeded"
  await expect(rounds).toHaveValue("final", { timeout: 10_000 })
  await expect(page.getByRole("link", { name: "最终权重" })).toHaveAttribute(
    "href",
    `/weights?source_experiment_id=${experimentId}`,
  )
  await expect(page.getByRole("row", { name: /客户端 A mape 0\.31 mape 0\.29/ })).toBeVisible()
  await rounds.selectOption("2")
  await expect(page.getByRole("row", { name: /客户端均值 — 0\.5/ })).toBeVisible()
})

test("demo rejects overlapping batteries before starting a room", async ({ page }) => {
  const state = await mockFederated(page)
  await page.route("**/splits/merge/preview", (route) =>
    route.fulfill(
      envelope({
        sources: datasets,
        counts: { all: 19 },
        execution_ready: true,
      }),
    ),
  )
  await page.goto("/federated/experiments/demo")
  await page.getByLabel("客户端 A 数据集划分").selectOption("split-calce")
  await page.getByLabel("客户端 B 数据集划分").selectOption("split-matr")
  await page.getByRole("button", { name: "启动演示" }).click()
  await expect(page.getByText(/两个客户端的电池有重叠/)).toBeVisible()
  expect(state.creations).toHaveLength(0)
})

test("demo links back to the existing room when the second join fails", async ({ page }) => {
  const state = await mockFederated(page)
  await page.route("**/federated-clients", (route) => {
    const request = route.request()
    if (request.method() === "POST" && request.postDataJSON().name === "客户端 B") {
      return route.fulfill({ status: 409, json: { message: "数据集版本不可用" } })
    }
    return route.fallback()
  })
  await page.goto("/federated/experiments/demo")
  await page.getByLabel("客户端 A 数据集划分").selectOption("split-calce")
  await page.getByLabel("客户端 B 数据集划分").selectOption("split-matr")
  await page.getByRole("button", { name: "启动演示" }).click()
  await page.getByRole("link", { name: /查看已创建的实验/ }).click()
  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  await expect(page.getByRole("button", { name: "加入客户端" })).toBeEnabled()
  expect(state.creations).toHaveLength(1)
  expect(state.joins).toHaveLength(1)
})

test("a federated experiment creates a room, two clients join with their own datasets and training finishes", async ({
  page,
}) => {
  const state = await mockFederated(page)
  await page.goto("/experiments/new?task=federated")
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await expect(page.getByRole("heading", { level: 1, name: "新建联邦实验" })).toBeVisible()
  await expect(editorContent(page)).toContainText("type: BatteryLifeFederated")
  // A federated experiment names no dataset, so the new document has no split.
  await expect(editorContent(page)).not.toContainText("split:")

  await setYaml(page, configText)
  await expect.poll(() => state.validations.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  const validation = state.validations.at(-1) ?? {}
  expect(validation).toEqual({ config_text: configText, checkpoint_id: null })
  expect(Object.hasOwn(validation, "split_id")).toBe(false)
  expect(Object.hasOwn(validation, "federated_split_id")).toBe(false)
  await expect(page.getByText("服务端校验通过")).toBeVisible()

  await page.getByRole("button", { name: "保存草稿", exact: true }).click()
  await expect.poll(() => state.creations.length).toBe(1)
  const creation = state.creations[0] ?? {}
  expect(creation).toMatchObject({
    name: "联邦演示 实验",
    split_id: null,
    split_version: null,
  })
  // The server reads the room settings from the saved document itself.
  expect(Object.hasOwn(creation, "federated")).toBe(false)
  expect(Object.hasOwn(creation, "federated_split_id")).toBe(false)
  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  await expect(page.getByText("尚未创建房间，启动实验后创建。")).toBeVisible()
  await expect(page.getByRole("button", { name: "加入客户端" })).toBeDisabled()

  await page.getByRole("button", { name: "提交训练" }).click()
  await expect(page.getByText("等待客户端加入（已加入 0 / 需要 2）", { exact: true })).toBeVisible({
    timeout: 10_000,
  })

  await page.getByRole("button", { name: "加入客户端" }).click()
  let dialog = page.getByRole("dialog")
  await expect(
    dialog.getByText("客户端只使用你在这里选择的数据集，服务端和其他客户端不会知道它。"),
  ).toBeVisible()
  await expect(dialog.getByRole("textbox", { name: "客户端名称" })).toHaveValue("客户端1")
  await dialog.getByText("CALCE · 第 3 版").click()
  await dialog.getByRole("button", { name: "确认加入" }).click()
  await expect(page.getByText("等待客户端加入（已加入 1 / 需要 2）", { exact: true })).toBeVisible({
    timeout: 10_000,
  })
  await expect(page.getByRole("cell", { name: /客户端1/ })).toBeVisible()

  await page.getByRole("button", { name: "加入客户端" }).click()
  dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("textbox", { name: "客户端名称" })).toHaveValue("客户端2")
  await dialog.getByText("MATR · 第 1 版").click()
  await dialog.getByRole("button", { name: "确认加入" }).click()

  expect(state.joins).toEqual([
    { name: "客户端1", split_id: "split-calce", split_version: 3 },
    { name: "客户端2", split_id: "split-matr", split_version: 1 },
  ])
  await expect(page.getByText("训练中（已完成 1 / 2 轮）", { exact: true })).toBeVisible({
    timeout: 10_000,
  })
  await expect(page.getByRole("button", { name: "加入客户端" })).toBeDisabled()
  await expect(page.getByText("训练已开始，不能再加入客户端。")).toBeVisible()

  // The room finishes; the page polls, then reads the final model files.
  state.roomStatus = "completed"
  state.experimentState = "succeeded"
  await expect(page.getByText("训练已完成", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(
    page.getByText(
      "每一轮的验证和测试指标，是本轮开始时服务端下发的全局模型在各客户端自己的数据集上的平均值；最终模型的指标见结果。",
    ),
  ).toBeVisible()
  await expect(page.getByText("最后一轮（第 2 轮）")).toBeVisible()
  const client1 = page.getByRole("row", { name: /客户端1 8 0\.42/ })
  await expect(client1).toContainText("0.42")
  await expect(client1).toContainText("mape 0.31")
  await expect(client1).toContainText("mape 0.29")
  const client2 = page.getByRole("row", { name: /客户端2 6 0\.5/ })
  await expect(client2).toContainText("—")
  await expect(page.getByRole("img", { name: "validation · mape" })).toBeVisible()
})

test("federated experiments have their own list and detail back link", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const method = request.method()
    const success = (data: unknown) => route.fulfill(envelope(data))
    if (method === "GET" && path === "/validated-experiments") {
      const filtered = new URL(request.url()).searchParams.get("federated") === "true"
      const items = filtered
        ? [
            {
              id: experimentId,
              name: "联邦演示 实验",
              kind: "train",
              state: "draft",
              revision: 1,
              created_at: now,
              requested_device: "auto",
              effective_device: null,
              actual_device: null,
              actual_gpu_uuid: null,
              execution: null,
              collection: { status: "unavailable", error: null },
            },
          ]
        : []
      return success({ items, total: items.length, page: 1, page_size: 30 })
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}`) {
      return success(experiment("draft"))
    }
    if (method === "GET" && path === `/experiments/${experimentId}/artifacts`) return success([])
    if (method === "GET" && path === `/validated-experiments/${experimentId}/federated-clients`) {
      return success({ room: null, join_allowed: false, join_blocked_reason: null, clients: [] })
    }
    return success({ items: [], total: 0, page: 1, page_size: 50 })
  })

  await page.goto("/federated/experiments")
  await expect(page.getByRole("heading", { level: 1, name: "联邦实验" })).toBeVisible()
  const activeNav = page.locator('nav[aria-label="主导航"] a[aria-current="page"]')
  await expect(activeNav).toHaveText(/联邦实验/)
  const create = page.getByRole("link", { name: "新建联邦实验" }).first()
  await expect(create).toHaveAttribute("href", "/experiments/new?task=federated")

  await page.getByRole("link", { name: /联邦演示 实验/ }).click()
  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  await expect(page.getByRole("link", { name: "返回联邦实验" })).toHaveAttribute(
    "href",
    "/federated/experiments",
  )
  await expect(activeNav).toHaveText(/联邦实验/)
  await page.getByRole("link", { name: "返回联邦实验" }).click()
  await expect(page).toHaveURL("/federated/experiments")

  await page.goto("/experiments")
  await expect(page.getByText("还没有实验")).toBeVisible()
  await expect(page.getByRole("link", { name: "前往联邦实验" })).toHaveCount(0)
  await expect(page.getByText("联邦演示 实验")).toHaveCount(0)
})
