import { expect, type Page, test } from "@playwright/test"
import { defaultConfigSchema, success } from "./fixtures"

const now = "2026-12-06T10:00:00Z"
const federatedSplitId = "77777777-7777-4777-8777-777777777777"
const experimentId = "experiment-fed"

const federatedSplit = {
  id: federatedSplitId,
  name: "联邦演示",
  dataset: "MIX_large",
  base_split_id: null,
  base_split_version: null,
  content_hash: "hash",
  method: "dirichlet",
  seed: 7,
  client_count: 2,
  ratio: null,
  alpha: 0.5,
  revision: 1,
  counts: { clients: 2, members: 24, val: 4, test: 4 },
  payload: null,
  created_at: now,
  updated_at: now,
}

const federatedStrategies = [
  {
    name: "fedavg",
    description: "Sample-weighted Federated Averaging.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "fedprox",
    description: "FedAvg with a per-step proximal term controlled by mu.",
    parameters: {
      type: "object",
      properties: { mu: { type: "number", minimum: 0 } },
      required: ["mu"],
      additionalProperties: false,
    },
  },
]

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    federated: null,
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    federated: { runner: "deeplatform/federated-runner/v1", strategies: federatedStrategies },
  },
]

const experiment = {
  id: experimentId,
  experiment_id: experimentId,
  name: "联邦演示 实验",
  state: "succeeded",
  revision: 1,
  version: 1,
  requested_device: null,
  resolved_device: "cuda:0",
  actual_device: "cuda:0",
  actual_gpu_uuid: null,
  config_text: "task:\n  type: BatteryLifeFederated\n",
  split_text: "{}",
  split_id: null,
  split_version: null,
  federated_split_id: federatedSplitId,
  config_sha256: "config",
  split_sha256: "split",
  config: { task: { type: "BatteryLifeFederated" } },
  split: {},
  split_counts: { train: 24, val: 4, test: 4 },
  receipt: { execution_supported: true },
  provider_commit: "commit",
  checkpoint_id: null,
  created_at: now,
}

const result = {
  available: true,
  version: 1,
  best_epoch: 1,
  reason: null,
  metrics: [
    { stage: "validation", name: "mape", epoch: 1, granularity: "epoch", value: 0.31, unit: "" },
    { stage: "validation", name: "mape", epoch: 2, granularity: "epoch", value: 0.35, unit: "" },
  ],
  predictions: [],
  sources: [],
  warnings: [],
}

const clientsFile = {
  selection_rule: "lowest_validation_mape",
  best_round: 1,
  last_round: 2,
  rounds: {
    best: {
      round: 1,
      clients: [
        {
          name: "client-1",
          samples: 12,
          train: { loss: 0.51 },
          evaluation: { mape: 0.31, acc15: 0.42, rmse: 0.2 },
        },
      ],
    },
    last: {
      round: 2,
      clients: [
        {
          name: "client-2",
          samples: 12,
          train: { loss: 0.47 },
          evaluation: { mape: 0.35, acc15: 0.4, rmse: 0.22 },
        },
      ],
    },
  },
}

const clientsArtifact = {
  id: "artifact-clients",
  experiment_id: experimentId,
  component_id: null,
  origin: "provider_process",
  kind: "file",
  name: "federated_clients.json",
  sha256: "sha",
  size: 100,
  availability: "available",
  is_directory: false,
  created_at: now,
}

async function mockApi(page: Page, mode: "success" | "limitation") {
  const state = {
    validations: [] as Record<string, unknown>[],
    creations: [] as Record<string, unknown>[],
    submits: 0,
  }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const method = request.method()
    const body =
      method === "POST" && request.postData() ? (request.postDataJSON() as Record<string, unknown>) : {}

    if (method === "GET" && path === "/training/config-schema") return success(route, defaultConfigSchema)
    if (method === "GET" && path === "/components") return success(route, [])
    if (method === "GET" && path === "/training/tasks") return success(route, tasks)
    if (method === "GET" && path === "/splits")
      return success(route, { items: [], total: 0, page: 1, page_size: 100 })
    if (method === "GET" && path === "/scheduler/resources") return success(route, [])
    if (method === "GET" && path === "/federated-splits")
      return success(route, { items: [federatedSplit], total: 1, page: 1, page_size: 100 })
    if (method === "GET" && path === `/federated-splits/${federatedSplitId}`)
      return success(route, federatedSplit)
    if (method === "POST" && path === "/training/validation") {
      state.validations.push(body)
      if (mode === "limitation") {
        return success(route, {
          valid: false,
          execution_supported: false,
          config: {},
          split: {},
          split_text: "{}",
          split_id: null,
          split_version: null,
          federated_split_id: federatedSplitId,
          receipt: {},
          limitations: ["federated_split_missing"],
          limitation_details: [],
          checkpoint: null,
        })
      }
      return success(route, {
        valid: true,
        execution_supported: true,
        config: {},
        split: {},
        split_text: '{"dataset":"MIX_large"}',
        split_id: null,
        split_version: null,
        federated_split_id: federatedSplitId,
        receipt: { execution_supported: true },
        limitations: [],
        limitation_details: [],
        checkpoint: null,
      })
    }
    if (method === "POST" && path === "/validated-experiments") {
      state.creations.push(body)
      return success(route, experiment, 201)
    }
    if (method === "POST" && path === `/validated-experiments/${experimentId}/submit`) {
      state.submits += 1
      return success(route, experiment)
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}`)
      return success(route, experiment)
    if (method === "GET" && path === `/experiments/${experimentId}/results`) return success(route, result)
    if (method === "GET" && path === `/experiments/${experimentId}/artifacts`)
      return success(route, [clientsArtifact])
    if (method === "GET" && path === `/artifacts/${clientsArtifact.id}/preview/text`)
      return route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: JSON.stringify(clientsFile),
      })
    return success(route, {})
  })
  return state
}

test("a federated experiment is created from the task the provider declares", async ({ page }) => {
  const state = await mockApi(page, "success")

  await page.goto(`/experiments/new?task=federated&federated_split=${federatedSplitId}`)
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText(`federated_split: ${federatedSplitId}`)
  await expect(yaml).toContainText("BatteryLifeFederated")
  await yaml.fill(
    [
      "batteryland:",
      "  name: 联邦演示 实验",
      `  federated_split: ${federatedSplitId}`,
      "mate:",
      "  seed: 42",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy:",
      "      name: fedprox",
      "      parameters:",
      "        mu: 0.1",
      "    rounds: 2",
      "    local_epochs: 1",
    ].join("\n"),
  )

  await expect.poll(() => state.validations.length).toBeGreaterThanOrEqual(1)
  const validation = state.validations.at(-1) ?? {}
  expect(validation.federated_split_id).toBe(federatedSplitId)
  expect(validation.split_id ?? null).toBeNull()
  const config = String(validation.config_text)
  expect(config).toContain("BatteryLifeFederated")
  expect(config).toContain("fedprox")
  expect(config).toContain("mu: 0.1")
  expect(config).toContain("rounds: 2")
  expect(config).toContain("local_epochs: 1")

  await expect(page.getByText("服务端校验通过")).toBeVisible()
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await page.getByRole("button", { name: "保存草稿" }).click()
  await expect.poll(() => state.creations.length).toBe(1)
  expect(state.submits).toBe(0)
  expect(state.creations[0].federated_split_id).toBe(federatedSplitId)
  expect(state.creations[0].split_id ?? null).toBeNull()
  expect(state.creations[0].split_text).toBe('{"dataset":"MIX_large"}')

  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  await expect(page.locator("dt", { hasText: "联邦划分" })).toBeVisible()
  await expect(page.getByText("最佳轮次（第 1 轮）")).toBeVisible()
  await expect(page.getByText("最后一轮（第 2 轮）")).toBeVisible()
  await expect(page.getByText("client-1", { exact: true })).toBeVisible()
  await expect(page.getByText("client-2", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "轮次权重" })).toBeVisible()
})

test("a missing federated split is explained in Chinese", async ({ page }) => {
  await mockApi(page, "limitation")

  await page.goto(`/experiments/new?task=federated&federated_split=${federatedSplitId}`)
  const yaml = page.getByRole("textbox", { name: "YAML 配置编辑器" })
  await expect(yaml).toContainText(`federated_split: ${federatedSplitId}`)
  await yaml.fill(
    [
      "batteryland:",
      "  name: 联邦实验",
      `  federated_split: ${federatedSplitId}`,
      "mate:",
      "  seed: 1",
      "  experiment: fed",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "",
    ].join("\n"),
  )
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "校验配置", exact: true }).click()
  await expect(page.getByText("未通过校验")).toBeVisible()
  const bindingLine = await yaml
    .locator(".cm-line")
    .filter({ hasText: /federated_split/ })
    .first()
    .boundingBox()
  if (!bindingLine) throw new Error("federated_split line is not laid out")
  await page.mouse.move(0, 0)
  await page.mouse.move(bindingLine.x + 24, bindingLine.y + bindingLine.height / 2)
  await expect(page.getByText("所选联邦划分已不存在，请重新选择。")).toBeVisible()
  await expect(page.getByText("未通过校验")).toBeVisible()
})
