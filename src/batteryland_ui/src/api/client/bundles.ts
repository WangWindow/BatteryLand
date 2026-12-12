import type { components } from "../schema"
import { get, qs, request, resource } from "./request"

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

/**
 * Stage-1 interface contributions returned by GET /api/v1/bundles/ui.
 *
 * The generated schema carries pages/nav and nullable slot detail. A usable
 * stage-1 download slot always supplies its label, kind and path template, so
 * the host-facing slot type makes them required.
 */
export type BundleUiPage = components["schemas"]["BundleUiPage"]

/** A nav entry keyed to a page; `title`/`icon` are optional extensions. */
export type BundleUiNav = components["schemas"]["BundleUiNav"] & {
  title?: string | null
  icon?: string | null
}

export type BundleUiSlot = components["schemas"]["BundleUiSlot"] & {
  label: string
  kind: "download"
  path: string
}

export type BundleUiBundle = Omit<components["schemas"]["BundleUiBundle"], "pages" | "nav" | "slots"> & {
  pages: BundleUiPage[]
  nav: BundleUiNav[]
  slots: BundleUiSlot[]
}

export type BundleUiCatalog = Omit<components["schemas"]["BundleUiCatalog"], "bundles"> & {
  bundles: BundleUiBundle[]
}

const bundles = resource("/bundles")

export const bundlesApi = {
  list: (params: { q?: string; page?: number; page_size?: number }, signal?: AbortSignal) =>
    get<BundlePage>(`${bundles.list}${qs(params)}`, signal),
  detail: (id: string, version: string | null | undefined, signal?: AbortSignal) =>
    get<BundleDetail>(`${bundles.one(id)}${qs({ version: version ?? undefined })}`, signal),
  /**
   * The catalog is a live capability map: the backend answers no-store, and
   * the request must bypass the browser cache so enable/disable takes effect
   * on the next navigation or reload.
   */
  uiCatalog: (signal?: AbortSignal) => request<BundleUiCatalog>("/bundles/ui", { signal, cache: "no-store" }),
}
