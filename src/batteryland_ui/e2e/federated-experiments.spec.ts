import { expect, type Page, type Route, test } from "@playwright/test"
import { envelope, mockEditor } from "./fixtures"
import {
  applyCodeAction,
  editorContent,
  editorLines,
  expectHoverText,
  hoverLine,
  hoverRange,
  setYaml,
  yamlEditor,
} from "./monaco"

const now = "2026-12-06T10:00:00Z"
const splitId = "33333333-3333-4333-8333-333333333333"
const federatedSplitId = "77777777-7777-4777-8777-777777777777"
const experimentId = "experiment-fed"
const succeededId = "experiment-fed-succeeded"
const legacyId = "experiment-legacy"

const split = {
  id: splitId,
  name: "CALCE",
  sources: [],
  origin: "created",
  source_ref: null,
  read_only: false,
  execution_ready: true,
  resolution: { matched: 13, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 3,
  version: 3,
  counts: { train: 20, val: 2, test: 2 },
  payload: null,
  statistics: null,
  created_at: now,
}

const settingsSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  required: ["method", "seed"],
  additionalProperties: false,
  properties: {
    method: {
      type: "string",
      enum: ["random", "by_dataset", "by_dataset_ratio", "dirichlet"],
      description: "Partition algorithm.",
    },
    client_count: {
      type: ["integer", "null"],
      minimum: 2,
      maximum: 10_000,
      description: "Number of clients.",
    },
    ratio: { type: ["number", "null"], minimum: 0, maximum: 1 },
    alpha: { type: ["number", "null"], exclusiveMinimum: 0 },
    seed: {
      type: "integer",
      minimum: 0,
      maximum: 4_294_967_295,
      description: "Explicit random seed.",
    },
  },
  allOf: [
    {
      if: { properties: { method: { enum: ["random", "dirichlet"] } }, required: ["method"] },
      // biome-ignore lint/suspicious/noThenProperty: JSON Schema keyword
      then: { required: ["client_count"] },
    },
    {
      if: { properties: { method: { const: "by_dataset_ratio" } }, required: ["method"] },
      // biome-ignore lint/suspicious/noThenProperty: JSON Schema keyword
      then: { required: ["ratio"] },
    },
    {
      if: { properties: { method: { const: "dirichlet" } }, required: ["method"] },
      // biome-ignore lint/suspicious/noThenProperty: JSON Schema keyword
      then: { required: ["alpha"] },
    },
  ],
}

const envSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    split: {
      type: "object",
      properties: { id: { type: "string" }, version: { type: "integer" } },
    },
    federated: settingsSchema,
    federated_split: { type: "string" },
    checkpoint: { type: "string" },
  },
}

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
    schema: {
      params: [
        { name: "strategy", required: true, configurable: true },
        { name: "rounds", required: true, annotation: "int", configurable: true },
        { name: "local_epochs", required: true, annotation: "int", configurable: true },
      ],
      required: ["strategy", "rounds", "local_epochs"],
      accepts_extra_params: false,
    },
    envelope: envSchema,
    federated: { runner: "deeplatform/federated-runner/v1", strategies: [] },
  },
]

const payload = {
  dataset: "CALCE",
  clients: [
    { name: "client-1", files: ["cell-a.csv", "cell-b.csv"] },
    { name: "client-2", files: ["cell-c.csv"] },
  ],
  val: ["val-1.csv"],
  test: ["test-1.csv"],
}

const federatedRow = {
  id: federatedSplitId,
  name: `auto:${"a".repeat(16)}`,
  dataset: "CALCE",
  base_split_id: splitId,
  base_split_version: 3,
  content_hash: "abcdef0123456789abcdef0123456789",
  method: "random",
  seed: 42,
  client_count: 2,
  ratio: null,
  alpha: null,
  revision: 1,
  counts: { clients: 2, members: 3, val: 1, test: 1 },
  payload,
  created_at: now,
  updated_at: now,
}

const configText = [
  "batteryland:",
  "  name: 联邦演示 实验",
  "  split:",
  `    id: ${splitId}`,
  "    version: 3",
  "  federated:",
  "    method: random",
  "    client_count: 2",
  "    seed: 42",
  "mate:",
  "  seed: 42",
  "  experiment: fed",
  "  device: auto",
  "task:",
  "  type: BatteryLifeFederated",
  "  params:",
  "    strategy:",
  "      name: fedavg",
  "      parameters: {}",
  "    rounds: 2",
  "    local_epochs: 1",
  "",
].join("\n")

const experiment = {
  id: experimentId,
  experiment_id: experimentId,
  name: "联邦演示 实验",
  state: "draft",
  revision: 1,
  version: 1,
  requested_device: null,
  resolved_device: null,
  actual_device: null,
  actual_gpu_uuid: null,
  config_text: configText,
  split_text: JSON.stringify(payload),
  split_id: null,
  split_version: null,
  federated_split_id: federatedSplitId,
  config_sha256: "config",
  split_sha256: "split",
  config: { task: { type: "BatteryLifeFederated" } },
  split: payload,
  split_counts: { train: 3, val: 1, test: 1 },
  receipt: {
    execution_supported: true,
    split_ref: { federated: { content_hash: federatedRow.content_hash } },
  },
  provider_commit: "commit",
  checkpoint_id: null,
  created_at: now,
}

const succeeded = {
  ...experiment,
  id: succeededId,
  experiment_id: succeededId,
  state: "succeeded",
  revision: 2,
}

const federatedSummary = {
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
}

const computedValidation = {
  valid: true,
  execution_supported: true,
  config: {},
  split: payload,
  split_text: JSON.stringify(payload),
  split_id: splitId,
  split_version: 3,
  federated_split_id: null,
  federated: {
    dataset: "CALCE",
    method: "random",
    seed: 42,
    client_count: 2,
    ratio: null,
    alpha: null,
    clients: [
      { name: "client-1", member_count: 2, labelled_count: 2, labels: {} },
      { name: "client-2", member_count: 1, labelled_count: 1, labels: {} },
    ],
    val_count: 1,
    test_count: 1,
    base_split_id: splitId,
    base_split_version: 3,
    content_hash: federatedRow.content_hash,
    settings_sha256: "settings",
  },
  receipt: { execution_supported: true },
  limitations: [],
  limitation_details: [],
  checkpoint: null,
}

function battery(id: string, fileName: string) {
  return {
    id,
    source_id: "src-1",
    file_name: fileName,
    relative_key: fileName,
    parent_battery_id: null,
    metadata: {},
    availability: "available",
    file_size_bytes: 1024,
    modified_at_ns: null,
    created_at: now,
  }
}

type State = {
  validations: Array<Record<string, unknown>>
  creations: Array<Record<string, unknown>>
  previews: Array<Record<string, unknown>>
  submits: number
}

async function mockFederatedEditor(page: Page): Promise<State> {
  const state: State = { validations: [], creations: [], previews: [], submits: 0 }
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    validations: [computedValidation],
    validateBodies: state.validations,
    extraRoutes: async (route: Route, path: string, method: string) => {
      if (method === "POST" && path === "/federated-splits/preview") {
        state.previews.push(route.request().postDataJSON() as Record<string, unknown>)
        await route.fulfill(envelope(computedValidation.federated))
        return true
      }
      if (method === "POST" && path === "/validated-experiments") {
        state.creations.push(route.request().postDataJSON() as Record<string, unknown>)
        await route.fulfill(envelope(experiment, 201))
        return true
      }
      if (method === "POST" && path === `/validated-experiments/${experimentId}/submit`) {
        state.submits += 1
        await route.fulfill(envelope(experiment))
        return true
      }
      if (method === "GET" && path === `/validated-experiments/${experimentId}`) {
        await route.fulfill(envelope(experiment))
        return true
      }
      if (method === "GET" && path === `/validated-experiments/${succeededId}`) {
        await route.fulfill(envelope(succeeded))
        return true
      }
      if (
        method === "GET" &&
        (path === `/experiments/${experimentId}/artifacts` ||
          path === `/experiments/${succeededId}/artifacts`)
      ) {
        await route.fulfill(envelope([]))
        return true
      }
      if (method === "GET" && path === `/experiments/${succeededId}/results`) {
        await route.fulfill(
          envelope({
            available: true,
            version: 1,
            reason: null,
            warnings: [],
            predictions: [],
            metrics: [
              {
                stage: "validation",
                name: "mape",
                epoch: 1,
                granularity: "epoch",
                value: 0.31,
                unit: "ratio",
              },
              {
                stage: "validation",
                name: "mape",
                epoch: 2,
                granularity: "epoch",
                value: 0.28,
                unit: "ratio",
              },
            ],
          }),
        )
        return true
      }
      if (method === "GET" && path === `/experiments/${succeededId}/metrics`) {
        await route.fulfill(
          envelope({
            items: [
              {
                stage: "validation",
                name: "mape",
                epoch: 1,
                granularity: "epoch",
                value: 0.31,
                unit: "ratio",
              },
              {
                stage: "validation",
                name: "mape",
                epoch: 2,
                granularity: "epoch",
                value: 0.28,
                unit: "ratio",
              },
            ],
            total: 2,
            page: 1,
            page_size: 200,
          }),
        )
        return true
      }
      if (method === "GET" && path === `/federated-splits/${federatedSplitId}`) {
        await route.fulfill(envelope(federatedRow))
        return true
      }
      if (method === "GET" && path === `/federated-splits/${federatedSplitId}/members`) {
        const client = new URL(route.request().url()).searchParams.get("client") ?? ""
        const files = client === "client-2" ? ["cell-c.csv"] : ["cell-a.csv", "cell-b.csv"]
        await route.fulfill(
          envelope({
            items: files.map((name, index) => battery(`${client}-${index}`, name)),
            total: files.length,
            page: 1,
            page_size: 100,
          }),
        )
        return true
      }
      return false
    },
  })
  return state
}

test("a computed federated experiment is validated, saved and summarised", async ({ page }) => {
  const state = await mockFederatedEditor(page)
  await page.goto(`/experiments/new?task=federated&split=${splitId}`)
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await expect(page.getByRole("heading", { level: 1, name: "新建联邦实验" })).toBeVisible()
  await expect(page).toHaveTitle("新建联邦实验 · BatteryLand")
  await expect(page.getByRole("link", { name: "返回联邦实验" })).toHaveAttribute(
    "href",
    "/federated/experiments",
  )
  const editorNav = page.locator('nav[aria-label="主导航"] a[aria-current="page"]')
  await expect(editorNav).toHaveCount(1)
  await expect(editorNav).toHaveText(/联邦实验/)
  await expect(editorContent(page)).toContainText("type: BatteryLifeFederated")
  await setYaml(
    page,
    [
      "batteryland:",
      "  name: 联邦演示 实验",
      "  split:",
      `    id: ${splitId}`,
      "    version: 3",
      "mate:",
      "  seed: 42",
      "  experiment: fed",
      "  device: auto",
      "task:",
      "  type: BatteryLifeFederated",
      "  params:",
      "    strategy:",
      "      name: fedavg",
      "      parameters: {}",
      "    rounds: 2",
      "    local_epochs: 1",
    ].join("\n"),
  )
  await expect.poll(() => state.validations.length).toBeGreaterThanOrEqual(1)

  // The task envelope turns the absent block into an error whose fix inserts
  // only empty keys.
  await page.keyboard.press("Escape")
  const marker = page.locator(".squiggly-error").first()
  await expect(marker).toBeVisible()
  await hoverRange(page, marker)
  await editorLines(page)
    .filter({ hasText: /^batteryland:/ })
    .first()
    .click()
  await applyCodeAction(page, "插入 2 个设置项")
  await expect(editorContent(page)).toContainText("federated:")
  await expect(editorLines(page).filter({ hasText: /^\s*method:\s*$/ })).toHaveCount(1)
  await expect(editorLines(page).filter({ hasText: /^\s*seed:\s*$/ })).toHaveCount(1)
  await expect(editorContent(page)).not.toContainText("method: random")

  await setYaml(page, configText)
  await expect.poll(() => state.validations.at(-1)?.config_text, { timeout: 10_000 }).toBe(configText)
  const validation = state.validations.at(-1) ?? {}
  expect(validation).toMatchObject({
    config_text: configText,
    split_id: splitId,
    split_version: 3,
    checkpoint_id: null,
  })
  expect(Object.hasOwn(validation, "federated_split_id")).toBe(false)
  await expect(page.getByText("服务端校验通过")).toBeVisible()

  await expect.poll(() => state.previews.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  const preview = state.previews.at(-1) ?? {}
  expect(preview).toMatchObject({ base_split_id: splitId, method: "random", seed: 42 })

  // Hovering the federated block shows the computed per-client member counts.
  const federatedLine = editorLines(page)
    .filter({ hasText: /^\s*federated:/ })
    .first()
  await expect(federatedLine).toBeVisible()
  await hoverLine(page, federatedLine, 24)
  await expectHoverText(page, /client-1 2 个成员/)

  await page.getByRole("button", { name: "保存草稿" }).click()
  await expect.poll(() => state.creations.length).toBe(1)
  const creation = state.creations[0] ?? {}
  expect(creation).toMatchObject({ name: "联邦演示 实验", split_id: splitId, split_version: 3 })
  expect(Object.hasOwn(creation, "federated_split_id")).toBe(false)
  expect(state.submits).toBe(0)

  await expect(page).toHaveURL(new RegExp(`/experiments/${experimentId}$`))
  await expect(page).toHaveTitle("联邦演示 实验 · BatteryLand")
  const activeNav = page.locator('nav[aria-label="主导航"] a[aria-current="page"]')
  await expect(activeNav).toHaveText(/联邦实验/)
  await expect(page.getByRole("link", { name: "返回联邦实验" })).toHaveAttribute(
    "href",
    "/federated/experiments",
  )
  const partitionCell = page.locator("dt", { hasText: "联邦划分" }).locator("..")
  await expect(partitionCell.getByText("CALCE", { exact: false })).toBeVisible()
  await expect(partitionCell.getByText(/基础划分 v3/)).toBeVisible()
  await expect(partitionCell.getByText(/随机等分 · 2 个客户端/)).toBeVisible()
  await expect(partitionCell.getByText(/种子 42/)).toBeVisible()
  await page.getByRole("button", { name: /client-1/ }).click()
  await expect(page.getByRole("listitem", { name: "cell-a.csv" })).toBeVisible()

  // A finished federated experiment adds the per-round metric chart at the top
  // of the results section.
  await page.goto(`/experiments/${succeededId}`)
  await expect(page.getByRole("heading", { name: "实验结果" })).toBeVisible()
  await expect(page.getByText("validation · mape")).toBeVisible()
  await expect(page.getByRole("img", { name: "validation · mape" })).toBeVisible()
})

test("federated experiments have their own list and detail back link", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1", "")
    const method = request.method()
    const success = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, message: "ok", data }),
      })
    if (method === "GET" && path === "/validated-experiments") {
      const filtered = url.searchParams.get("federated") === "true"
      const items = filtered ? [federatedSummary] : []
      return success({ items, total: items.length, page: 1, page_size: 30 })
    }
    if (method === "GET" && path === `/validated-experiments/${experimentId}`) {
      return success(experiment)
    }
    if (method === "GET" && path === `/experiments/${experimentId}/artifacts`) return success([])
    if (method === "GET" && path === `/federated-splits/${federatedSplitId}`) return success(federatedRow)
    return success({ items: [], total: 0, page: 1, page_size: 50 })
  })

  await page.goto("/federated/experiments")
  await expect(page.getByRole("heading", { level: 1, name: "联邦实验" })).toBeVisible()
  await expect(page.getByText("把基础数据集分给多个客户端，在这一页新建、提交和管理联邦实验。")).toBeVisible()
  const activeNav = page.locator('nav[aria-label="主导航"] a[aria-current="page"]')
  await expect(activeNav).toHaveText(/联邦实验/)
  const create = page.getByRole("link", { name: "新建联邦实验" }).first()
  await expect(create).toHaveAttribute("href", "/experiments/new?task=federated")
  await expect(page.getByRole("link", { name: /联邦演示 实验/ })).toBeVisible()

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
  await expect(page.getByRole("link", { name: "前往联邦实验" })).toHaveAttribute(
    "href",
    "/federated/experiments",
  )
  await expect(page.getByText("联邦演示 实验")).toHaveCount(0)
})

test("a legacy draft keeps its stored YAML and federated_split_id request", async ({ page }) => {
  const legacyText = [
    "batteryland:",
    "  name: 旧联邦实验",
    "  federated_split: fed-legacy",
    "mate:",
    "  seed: 1",
    "  experiment: legacy",
    "  device: auto",
    "task:",
    "  type: BatteryLifeFederated",
    "",
  ].join("\n")
  const validations: Array<Record<string, unknown>> = []
  await mockEditor(page, {
    tasks,
    components: [],
    split,
    splitId,
    validations: [{ ...computedValidation, federated: null, federated_split_id: "fed-legacy" }],
    validateBodies: validations,
    extraRoutes: async (route: Route, path: string, method: string) => {
      if (method === "GET" && path === `/validated-experiments/${legacyId}`) {
        await route.fulfill(
          envelope({
            ...experiment,
            id: legacyId,
            experiment_id: legacyId,
            name: "旧联邦实验",
            config_text: legacyText,
            split: payload,
            split_id: null,
            split_version: null,
            federated_split_id: "fed-legacy",
          }),
        )
        return true
      }
      return false
    },
  })

  await page.goto(`/experiments/new?edit=${legacyId}`)
  const yaml = yamlEditor(page)
  await yaml.waitFor()
  await expect(editorContent(page)).toContainText("federated_split: fed-legacy")
  await expect(editorLines(page).filter({ hasText: /^\s*federated:/ })).toHaveCount(0)
  await expect.poll(() => validations.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  const body = validations.at(-1) ?? {}
  expect(body).toMatchObject({
    config_text: legacyText,
    federated_split_id: "fed-legacy",
  })
  expect(Object.hasOwn(body, "split_id")).toBe(false)
})
