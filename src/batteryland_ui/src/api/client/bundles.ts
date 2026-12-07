import type { components } from "../schema"
import { get, qs, resource } from "./request"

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

const bundles = resource("/bundles")

export const bundlesApi = {
  list: (params: { q?: string; page?: number; page_size?: number }, signal?: AbortSignal) =>
    get<BundlePage>(`${bundles.list}${qs(params)}`, signal),
  detail: (id: string, version: string | null | undefined, signal?: AbortSignal) =>
    get<BundleDetail>(`${bundles.one(id)}${qs({ version: version ?? undefined })}`, signal),
}
