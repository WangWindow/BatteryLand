import type { Page, Route } from "@playwright/test"

export type Job = {
  id: string
  kind: "train" | "analysis_index"
  name: string
  state: string
  requested_device: string | null
  assigned_device: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  progress: {
    analyzed: number
    failed: number
    pending: number
    total: number
    job_total?: number
    job_done?: number
  } | null
  error: string | null
  experiment_id: string | null
}

const now = "2026-12-05T10:00:00Z"

export function envelope(data: unknown, status = 200) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, message: "ok", data }),
  }
}

export function success(route: Route, data: unknown, status = 200) {
  return route.fulfill(envelope(data, status))
}

/** Bind `success` to one route inside a `page.route` handler. */
export function successFor(route: Route) {
  return (data: unknown, status = 200) => success(route, data, status)
}

export function job(patch: Partial<Job> & Pick<Job, "id" | "kind" | "name" | "state">): Job {
  return {
    requested_device: "auto",
    assigned_device: patch.state === "queued" ? null : "cuda:0",
    created_at: now,
    started_at: patch.state === "queued" ? null : "2026-12-05T10:00:02Z",
    finished_at: null,
    progress: null,
    error: null,
    experiment_id: patch.kind === "train" ? patch.id : null,
    ...patch,
  }
}

function taskSchema(
  type: string,
  kind: string,
  params: Record<string, unknown> = {},
  required: string[] = [],
) {
  return {
    title: type,
    type: "object",
    description: `${kind} task`,
    properties: {
      type: { type: "string", default: type, description: "已注册的任务类型" },
      params: { type: "object", properties: params, required },
    },
    required: ["type"],
  }
}

function componentSchema(
  type: string,
  params: Record<string, unknown>,
  required: string[],
  extra: Record<string, unknown> = {},
) {
  return {
    title: type,
    type: "object",
    properties: {
      type: { type: "string", default: type, description: "已注册的组件类型" },
      name: { type: "string", description: "实例名称" },
      params: {
        type: "object",
        properties: params,
        required,
        description: "构造参数；支持 @名称 引用。",
      },
    },
    required: ["type", "params"],
    ...extra,
  }
}

function scopeSchema(component: string) {
  return {
    anyOf: [
      { $ref: `#/definitions/component:${component}` },
      { type: "array", items: { $ref: `#/definitions/component:${component}` } },
    ],
  }
}

/** Realistic declaration shape for working with the editor without local fallbacks. */
export const defaultConfigSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "Deeplatform 实验配置",
  type: "object",
  properties: {
    mate: {
      type: "object",
      description: "实验元数据",
      properties: {
        seed: { type: "integer", description: "随机种子" },
        experiment: { type: "string", description: "运行标识" },
      },
      required: ["seed", "experiment"],
      additionalProperties: true,
    },
    task: { $ref: "#/definitions/component:task" },
    model: { $ref: "#/definitions/scope:model" },
    datafactory: { $ref: "#/definitions/scope:datafactory" },
    loss: { $ref: "#/definitions/scope:loss" },
    optimizers: { $ref: "#/definitions/scope:optimizers" },
    schedulers: { $ref: "#/definitions/scope:schedulers" },
    metric: { $ref: "#/definitions/scope:metric" },
    validate: { $ref: "#/definitions/scope:validate" },
    runtime: { $ref: "#/definitions/scope:runtime" },
    others: { $ref: "#/definitions/scope:others" },
    hook: { $ref: "#/definitions/scope:hook" },
  },
  patternProperties: {
    "^[mM][oO][dD][eE][lL]$(?![\\s\\S])": { $ref: "#/definitions/scope:model" },
  },
  required: ["mate", "task"],
  additionalProperties: false,
  definitions: {
    "component:task": {
      oneOf: [
        taskSchema("BatteryLifeRun", "train"),
        taskSchema("BatteryLifeFinetune", "finetune", {}, []),
        taskSchema(
          "BatteryLifeFederated",
          "federated",
          {
            strategy: { description: "聚合算法" },
            rounds: { description: "聚合轮数" },
            local_epochs: { description: "本地轮数" },
          },
          ["strategy", "rounds"],
        ),
        taskSchema("BatteryLifeEvaluate", "evaluate"),
        taskSchema(
          "LPFT",
          "finetune",
          { lp_epochs: { description: "预训练轮数" }, ft_epochs: { description: "微调轮数" } },
          ["lp_epochs", "ft_epochs"],
        ),
        taskSchema("mytask", "train"),
      ],
    },
    "component:model": {
      oneOf: [
        componentSchema(
          "CPMLP",
          {
            d_ff: { description: "前馈维度。必填构造参数，无默认值。" },
            d_model: { description: "模型维度。" },
            charge_discharge_length: { description: "充放电长度。" },
            early_cycle_threshold: { description: "早期循环阈值。" },
            dropout: { description: "随机失活。默认值：0。" },
            e_layers: { description: "编码层数。" },
            d_layers: { description: "解码层数。" },
          },
          [
            "d_ff",
            "d_model",
            "charge_discharge_length",
            "early_cycle_threshold",
            "dropout",
            "e_layers",
            "d_layers",
          ],
        ),
        componentSchema("CPTransformer", { d_model: { description: "模型维度。" } }, ["d_model"]),
      ],
    },
    "scope:model": scopeSchema("model"),
    "component:datafactory": {
      oneOf: [
        componentSchema(
          "BatteryLifeDatasetFactory",
          {
            dataset: { description: "数据集名称。" },
            batch_size: { description: "批大小。默认值：16。" },
            num_workers: { description: "数据线程数。默认值：8。" },
          },
          ["dataset"],
        ),
      ],
    },
    "scope:datafactory": scopeSchema("datafactory"),
    "component:loss": {
      oneOf: [
        componentSchema("mse", { reduction: { description: "归约方式。" } }, []),
        componentSchema("L2SP", { lambda_sp: { description: "惩罚系数。" } }, []),
        componentSchema("KDRegularization", { temperature: { description: "蒸馏温度。" } }, []),
      ],
    },
    "scope:loss": scopeSchema("loss"),
    "component:optimizers": {
      oneOf: [
        componentSchema(
          "adamBuilder",
          { model: { description: "模型引用。" }, lr: { description: "学习率。" } },
          ["model", "lr"],
        ),
      ],
    },
    "scope:optimizers": scopeSchema("optimizers"),
    "component:schedulers": {
      oneOf: [
        componentSchema(
          "oneCycleLRBuilder",
          { train_epochs: { description: "训练轮数。" }, max_lr: { description: "最大学习率。" } },
          ["train_epochs", "max_lr"],
        ),
      ],
    },
    "scope:schedulers": scopeSchema("schedulers"),
    "component:metric": {
      oneOf: [componentSchema("mape", {}, []), componentSchema("mae", {}, [])],
    },
    "scope:metric": scopeSchema("metric"),
    "component:validate": {
      oneOf: [componentSchema("batteryLifeValidate", { used_metric: { description: "指标引用。" } }, [])],
    },
    "scope:validate": scopeSchema("validate"),
    "component:runtime": {
      oneOf: [componentSchema("accelerator", { device: { description: "设备引用。" } }, [])],
    },
    "scope:runtime": scopeSchema("runtime"),
    "component:others": {
      oneOf: [componentSchema("earlystop", { enable: { description: "是否启用。" } }, [])],
    },
    "scope:others": scopeSchema("others"),
    "component:hook": {
      oneOf: [componentSchema("teacher_capture", {}, [])],
    },
    "scope:hook": scopeSchema("hook"),
  },
}

const seven = [
  "d_ff",
  "d_model",
  "charge_discharge_length",
  "early_cycle_threshold",
  "dropout",
  "e_layers",
  "d_layers",
]

/** Default constructor descriptors, matching the declaration above. */
export const defaultComponentSchemas: Record<string, Record<string, unknown>> = {
  "model/CPMLP": {
    scope: "model",
    type: "CPMLP",
    required: seven,
    accepts_extra_params: false,
    params: [
      { name: "d_ff", annotation: "int", required: true, configurable: true },
      { name: "d_model", annotation: "int", required: true, configurable: true },
      { name: "charge_discharge_length", annotation: "int", required: true, configurable: true },
      { name: "early_cycle_threshold", annotation: "int", required: true, configurable: true },
      { name: "dropout", annotation: "float", has_default: true, default: 0, configurable: true },
      { name: "e_layers", annotation: "int", required: true, configurable: true },
      { name: "d_layers", annotation: "int", required: true, configurable: true },
    ],
  },
  "model/CPTransformer": {
    scope: "model",
    type: "CPTransformer",
    required: ["d_model"],
    accepts_extra_params: false,
    params: [{ name: "d_model", annotation: "int", required: true, configurable: true }],
  },
  "loss/mse": {
    scope: "loss",
    type: "mse",
    required: [],
    accepts_extra_params: false,
    params: [
      {
        name: "reduction",
        annotation: `Literal["mean", "sum"]`,
        required: false,
        has_default: true,
        default: "mean",
        configurable: true,
      },
    ],
  },
  "datafactory/BatteryLifeDatasetFactory": {
    scope: "datafactory",
    type: "BatteryLifeDatasetFactory",
    required: ["dataset"],
    accepts_extra_params: false,
    params: [
      { name: "dataset", annotation: "str", required: true, configurable: true },
      { name: "batch_size", annotation: "int", has_default: true, default: 16, configurable: true },
    ],
  },
  "optimizers/adamBuilder": {
    scope: "optimizers",
    type: "adamBuilder",
    required: ["model", "lr"],
    accepts_extra_params: false,
    params: [
      { name: "model", annotation: "str", required: true, configurable: true },
      { name: "lr", annotation: "float", required: true, configurable: true },
    ],
  },
  "schedulers/oneCycleLRBuilder": {
    scope: "schedulers",
    type: "oneCycleLRBuilder",
    required: ["train_epochs", "max_lr"],
    accepts_extra_params: false,
    params: [
      { name: "train_epochs", annotation: "int", required: true, configurable: true },
      { name: "max_lr", annotation: "float", required: true, configurable: true },
    ],
  },
}

export type MockEditorOptions = {
  tasks: unknown
  components: unknown
  configSchema?: unknown
  componentSchemas?: Record<string, Record<string, unknown>>
  declarationGate?: Promise<void>
  declarationFailures?: { configSchema?: boolean; tasks?: boolean; components?: boolean }
  split?: unknown
  splitId?: string
  resources?: unknown
  resourcesFail?: boolean
  validations?: Array<Record<string, unknown>>
  validateBodies?: Array<Record<string, unknown>>
  notFoundFallback?: boolean
  extraRoutes?: (route: Route, path: string, method: string) => Promise<boolean> | boolean
}

export type MockEditorState = {
  validations: Array<Record<string, unknown>>
  validateBodies: Array<Record<string, unknown>>
}

const defaultValidation = {
  valid: true,
  config: {},
  split: {},
  split_text: "{}",
  split_id: "22222222-2222-4222-8222-222222222222",
  split_version: 3,
  receipt: { execution_supported: true },
  execution_supported: true,
  limitations: [],
  checkpoint: null,
}

function componentSchemaFor(
  options: MockEditorOptions,
  scope: string,
  type: string,
): Record<string, unknown> {
  const key = `${scope}/${type}`
  const explicit =
    options.componentSchemas?.[key] ??
    Object.entries(options.componentSchemas ?? {}).find(
      ([name]) => name.toLowerCase() === key.toLowerCase(),
    )?.[1]
  if (explicit) return explicit
  const fallback =
    defaultComponentSchemas[key] ??
    Object.entries(defaultComponentSchemas).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]
  if (fallback) return fallback
  const components = Array.isArray(options.components) ? options.components : []
  const component = components.find(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as Record<string, unknown>).scope === scope &&
      String((item as Record<string, unknown>).type).toLowerCase() === type.toLowerCase(),
  ) as Record<string, unknown> | undefined
  if (component?.schema && typeof component.schema === "object") {
    return component.schema as Record<string, unknown>
  }
  return { scope, type, params: [], required: [], accepts_extra_params: true }
}

/** Mock the routes the experiment editor requests, plus each spec's own extras. */
export async function mockEditor(page: Page, options: MockEditorOptions): Promise<MockEditorState> {
  const state: MockEditorState = {
    validations: options.validations ?? [],
    validateBodies: options.validateBodies ?? [],
  }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const method = request.method()
    if (
      method === "GET" &&
      (path === "/training/config-schema" || path === "/training/tasks" || path === "/components")
    ) {
      if (options.declarationGate) await options.declarationGate
      const failure =
        path === "/training/config-schema"
          ? options.declarationFailures?.configSchema
          : path === "/training/tasks"
            ? options.declarationFailures?.tasks
            : options.declarationFailures?.components
      if (failure) return route.fulfill({ status: 500, body: "unavailable" })
    }
    if (method === "GET" && path === "/training/config-schema") {
      return route.fulfill(envelope(options.configSchema ?? defaultConfigSchema))
    }
    if (method === "GET" && path === "/training/tasks") {
      return route.fulfill(envelope(options.tasks))
    }
    if (method === "GET" && /^\/components\/[^/]+\/[^/]+\/schema$/.test(path)) {
      const [, , scope, type] = path.split("/")
      return route.fulfill(envelope(componentSchemaFor(options, scope, type)))
    }
    if (method === "GET" && path === "/components") {
      return route.fulfill(envelope(options.components))
    }
    if (method === "GET" && path === "/scheduler/resources") {
      if (options.resourcesFail) return route.fulfill({ status: 500, body: "boom" })
      return route.fulfill(envelope(options.resources ?? []))
    }
    if (method === "GET" && path === "/splits" && options.split !== undefined) {
      return route.fulfill(envelope({ items: [options.split], total: 1, page: 1, page_size: 100 }))
    }
    if (method === "GET" && path === `/splits/${options.splitId}` && options.split !== undefined) {
      return route.fulfill(envelope(options.split))
    }
    if (method === "POST" && path === "/training/validation") {
      state.validateBodies.push(request.postDataJSON() as Record<string, unknown>)
      const response =
        state.validations.length > 1 ? state.validations.shift() : (state.validations[0] ?? defaultValidation)
      return route.fulfill(envelope({ ...defaultValidation, ...response }))
    }
    if (options.extraRoutes && (await options.extraRoutes(route, path, method))) return
    if (options.notFoundFallback) {
      return route.fulfill({ status: 404, body: `Unmocked ${method} ${path}` })
    }
    return route.fulfill(envelope({}))
  })
  return state
}
