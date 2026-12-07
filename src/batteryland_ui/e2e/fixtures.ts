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

export type MockEditorOptions = {
  tasks: unknown
  components: unknown
  split?: unknown
  splitId?: string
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
    if (method === "GET" && path === "/training/tasks") {
      return route.fulfill(envelope(options.tasks))
    }
    if (method === "GET" && path === "/components") {
      return route.fulfill(envelope(options.components))
    }
    if (method === "GET" && path === "/scheduler/resources") {
      if (options.resourcesFail) return route.fulfill({ status: 500, body: "boom" })
      return route.fulfill(envelope([]))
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
