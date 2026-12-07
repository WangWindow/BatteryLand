import { ApiError, qs } from "@/api/client"
import type { components } from "@/api/schema"

export type BundleSummary = components["schemas"]["BundleSummary"]
export type BundleDetail = components["schemas"]["BundleDetail"]
export type BundleManifest = components["schemas"]["BundleManifest"]
export type BundleVerification = components["schemas"]["BundleVerification"]
export type BundleFinding = components["schemas"]["BundleFinding"]
export type BundlePage = {
  items: BundleSummary[]
  total: number
  page: number
  page_size: number
}

const root = "/api/v1"

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${root}${path}`, { signal })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown; detail?: unknown } | null
    const message =
      typeof body?.message === "string"
        ? body.message
        : typeof body?.detail === "string"
          ? body.detail
          : `请求失败（${response.status}）`
    throw new ApiError(response.status, message)
  }
  const body = (await response.json()) as { data: T }
  return body.data
}

export const bundlesApi = {
  list: (params: { q?: string; page?: number; page_size?: number }, signal?: AbortSignal) =>
    request<BundlePage>(`/bundles${qs(params)}`, signal),
  detail: (id: string, version: string | null | undefined, signal?: AbortSignal) =>
    request<BundleDetail>(
      `/bundles/${encodeURIComponent(id)}${qs({ version: version ?? undefined })}`,
      signal,
    ),
}
