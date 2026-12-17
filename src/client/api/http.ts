import type { ApiError } from "../../contracts/http/system"

/** All product requests stay on the workbench origin. */
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    ...options,
    headers: { "X-BatteryLand": "workbench", ...(options.body ? { "Content-Type": "application/json" } : {}) },
  }).catch((error: unknown) => {
    if (options.signal?.aborted) throw error
    throw new Error("无法连接 BatteryLand，请确认服务仍在运行。")
  })
  if (!response.ok) {
    const error: ApiError | null = await response.json().catch(() => null)
    throw new Error(error?.message || `请求失败（HTTP ${response.status}）。`)
  }
  if (response.status === 204) return undefined as T
  return response.json()
}
