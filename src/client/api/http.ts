import { type ApiError, changedServiceMessage } from "../../contracts/http/system"

import { reportProblem } from "../ui/problems"

export class RequestError extends Error {
  constructor(
    message: string,
    readonly code?: ApiError["code"],
    readonly purpose?: ApiError["purpose"],
  ) {
    super(message)
  }
}

// Bind once at boot. A stale tab must never target a different data directory.
let binding: string | undefined
let changed = false
const listeners = new Set<() => void>()
export const serviceChanged = () => changed
export function subscribeService(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function stopSession(): never {
  if (!changed) {
    changed = true
    reportProblem("本机服务", changedServiceMessage)
    for (const listener of listeners) listener()
  }
  throw new RequestError(changedServiceMessage, "instance_changed")
}

/** All product requests stay on the workbench origin. */
export async function requestResponse(path: string, options: RequestInit = {}) {
  if (changed) stopSession()
  const headers = new Headers(options.headers)
  headers.set("X-BatteryLand", binding ?? "workbench")
  if (typeof options.body === "string") headers.set("Content-Type", "application/json")
  const scope = `${options.method ?? "GET"} /api/${path.split("?")[0]}`
  const response = await fetch(`/api/${path}`, {
    ...options,
    headers,
  }).catch((error: unknown) => {
    if (options.signal?.aborted) throw error
    const failure = new RequestError("无法连接 BatteryLand，请确认服务仍在运行。")
    reportProblem("本机服务", failure, scope)
    throw failure
  })
  if (changed) stopSession()
  if (path === "library" && response.ok) {
    const incoming = response.headers.get("X-BatteryLand")
    if (!incoming?.startsWith("workbench/") || (binding && binding !== incoming)) stopSession()
    binding = incoming
  }
  if (!response.ok) {
    const error: ApiError | null = await response.json().catch(() => null)
    if (error?.code === "instance_changed") stopSession()
    const failure = new RequestError(
      error?.message || `请求失败（HTTP ${response.status}）。`,
      error?.code,
      error?.purpose,
    )
    if (error?.code !== "preview_expired")
      reportProblem(scope, failure, `HTTP ${response.status}`, { purpose: error?.purpose })
    throw failure
  }
  return response
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await requestResponse(path, options)
  if (response.status === 204) return undefined as T
  return response.json().catch((error: unknown) => {
    if (!options.signal?.aborted) reportProblem("读取响应", error, path.split("?")[0])
    throw error
  })
}

/** A chunk may end between UTF-8 bytes or carry several records at once. */
export async function readLines<T>(path: string, options: RequestInit, onValue: (item: T) => void) {
  const { body } = await requestResponse(path, options)
  if (!body) throw new Error("服务器未返回进度。")
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const lines = (pending + value).split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) if (line.trim()) onValue(JSON.parse(line))
    }
    if (pending.trim()) onValue(JSON.parse(pending))
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
