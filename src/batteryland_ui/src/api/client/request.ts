import type { AnalysisResponse, PendingAnalysis } from "./analysis-types"

const root = "/api/v1"

/** A field-level request error, addressed by the dotted request path (e.g. "body.client_count"). */
export type ApiFieldError = { path: string; message: string }

/** A failed API response, retaining the status and validation fields for retry and form decisions. */
export class ApiError extends Error {
  readonly status: number
  readonly fields: ApiFieldError[]

  constructor(status: number, message: string, fields: ApiFieldError[] = []) {
    super(message)
    this.status = status
    this.fields = fields
    this.name = "ApiError"
  }
}

export function retryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount > 0) return false
  if (!(error instanceof ApiError)) return error instanceof TypeError
  return error.status === 408 || error.status === 429 || error.status >= 500
}

export function qs(params: Record<string, unknown>): string {
  const search = new URLSearchParams()
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined || raw === null || raw === "") continue
    for (const value of Array.isArray(raw) ? raw : [raw]) search.append(key, String(value))
  }
  return search.size ? `?${search}` : ""
}

/** Paths for one API collection, so the `/api/v1/...` prefixes live in one place per domain. */
export function resource(base: string) {
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`
  return {
    list: base,
    one,
    under: (id: string, ...segments: string[]) =>
      segments.length
        ? `${one(id)}/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`
        : one(id),
  }
}

async function responseError(response: Response, prefix = "请求失败"): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as {
    message?: unknown
    detail?: unknown
    data?: { fields?: unknown }
  } | null
  const message =
    typeof body?.message === "string"
      ? body.message
      : typeof body?.detail === "string"
        ? body.detail
        : `${prefix}（${response.status}）`
  const rawFields: unknown[] = Array.isArray(body?.data?.fields) ? body.data.fields : []
  const fields = rawFields.flatMap((field) => {
    const data = field as { path?: unknown; message?: unknown } | null
    return typeof data?.path === "string" && typeof data.message === "string"
      ? [{ path: data.path, message: data.message }]
      : []
  })
  const details = fields.map((field) => `${field.path} ${field.message}`)
  return new ApiError(response.status, details.length ? `${message}：${details.join("；")}` : message, fields)
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${root}${path}`, init)
  if (!response.ok) throw await responseError(response)
  const body = (await response.json()) as { data: T }
  return body.data
}

export const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal })

export const getText = async (path: string, signal?: AbortSignal): Promise<string> => {
  const response = await fetch(`${root}${path}`, { signal })
  if (!response.ok) throw await responseError(response)
  return response.text()
}

export const send = <T>(path: string, body?: unknown, method = "POST", signal?: AbortSignal) =>
  request<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })

export const file = <T>(path: string, form: FormData, method = "POST") =>
  request<T>(path, { method, body: form })

/** Fetch an on-demand analysis; a 202 response reports work still in progress. */
export async function requestMaybePending<T>(
  path: string,
  signal?: AbortSignal,
): Promise<AnalysisResponse<T>> {
  const response = await fetch(`${root}${path}`, { signal })
  if (response.status === 202) {
    const body = (await response.json()) as { data: PendingAnalysis }
    return { kind: "pending", status: body.data.status }
  }
  if (!response.ok) throw await responseError(response)
  const body = (await response.json()) as { data: T }
  return { kind: "ready", data: body.data }
}

export async function download(path: string, name: string): Promise<void> {
  const response = await fetch(`${root}${path}`)
  if (!response.ok) throw await responseError(response, "下载失败")
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
