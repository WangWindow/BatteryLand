import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { useLocation } from "react-router-dom"
import type { BundleUiBundle, BundleUiCatalog, BundleUiNav, BundleUiPage } from "@/api/client/bundles"
import { bundlesApi } from "@/api/client/bundles"
import { NotFound } from "@/app/not-found"
import { ErrorNotice, Loading, usePageTitle } from "@/components/common"
import { PageHeader, PageShell } from "@/components/layout"
import { qk } from "@/lib/query-keys"

/** The static slot name a core page exposes to trusted first-party bundles. */
export const EXPERIMENT_DETAIL_ACTIONS = "experiment.detail.actions"

export type BundlePageEntry = {
  bundleId: string
  version: string
  page: BundleUiPage
}

export type BundleNavEntry = {
  key: string
  bundleId: string
  version: string
  group: string
  path: string
  title: string
  icon: string | null
}

export type BundleDownloadAction = {
  bundleId: string
  version: string
  action: string
  label: string
  path: string
}

/** A page module's contract: a default mount receiving the host-owned root. */
export type BundleUiMount = (root: HTMLElement) => (() => void) | undefined
export type BundleUiModule = { default?: BundleUiMount }
export type BundleModuleLoader = (url: string) => Promise<BundleUiModule>

/**
 * Stage 1 only catalogs trusted first-party modules. The import map in
 * index.html reserves the host-singleton namespace; pages must not rely on
 * bare specifiers until later stages pin host modules there.
 */
export const loadBundleModule: BundleModuleLoader = (url) => import(/* @vite-ignore */ url)

/**
 * The interface catalog is deliberately un-cached: the backend answers
 * no-store and staleTime 0 makes every mount/reload observe enable/disable.
 */
export function useBundleUiCatalog() {
  return useQuery({
    queryKey: qk.bundleUi(),
    queryFn: ({ signal }) => bundlesApi.uiCatalog(signal),
    staleTime: 0,
  })
}

function catalogBundles(catalog: BundleUiCatalog | null | undefined): BundleUiBundle[] {
  return Array.isArray(catalog?.bundles) ? catalog.bundles : []
}

function trimTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path
}

/** Find the catalog page whose path matches the current location. */
export function findBundlePage(
  catalog: BundleUiCatalog | null | undefined,
  pathname: string,
): BundlePageEntry | null {
  const path = trimTrailingSlash(pathname)
  for (const bundle of catalogBundles(catalog)) {
    const pages = Array.isArray(bundle.pages) ? bundle.pages : []
    for (const page of pages) {
      if (trimTrailingSlash(page.path) === path) {
        return { bundleId: bundle.id, version: bundle.version, page }
      }
    }
  }
  return null
}

/**
 * Flatten catalog nav entries. Nav keeps the backend's group/path shape and
 * takes its display title/icon from the page it points at; title/icon fields
 * on the nav item are tolerated as an extension.
 */
export function bundleNavEntries(catalog: BundleUiCatalog | null | undefined): BundleNavEntry[] {
  const entries: BundleNavEntry[] = []
  for (const bundle of catalogBundles(catalog)) {
    const pages = Array.isArray(bundle.pages) ? bundle.pages : []
    const navs: BundleUiNav[] = Array.isArray(bundle.nav) ? bundle.nav : []
    for (const nav of navs) {
      if (!nav.path) continue
      const page = pages.find((candidate) => candidate.path === nav.path)
      entries.push({
        key: `${bundle.id}:${nav.path}`,
        bundleId: bundle.id,
        version: bundle.version,
        group: nav.group?.trim() || "捆绑包",
        path: nav.path,
        title: nav.title?.trim() || page?.title || nav.path,
        icon: nav.icon ?? page?.icon ?? null,
      })
    }
  }
  return entries
}

/**
 * Append bundle nav after the core pages of its group; an unknown group
 * becomes a new section at the end. Core groups are copied, never mutated.
 */
export function mergeBundleNav<Page>(
  core: ReadonlyArray<{ label: string; pages: readonly Page[] }>,
  entries: readonly BundleNavEntry[],
  makePage: (entry: BundleNavEntry) => Page,
): Array<{ label: string; pages: Page[] }> {
  const groups = core.map((group) => ({ label: group.label, pages: [...group.pages] }))
  for (const entry of entries) {
    let group = groups.find((candidate) => candidate.label === entry.group)
    if (!group) {
      group = { label: entry.group, pages: [] }
      groups.push(group)
    }
    group.pages.push(makePage(entry))
  }
  return groups
}

/** Replace `{experiment_id}`-style placeholders in a slot path template. */
export function fillDownloadPath(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{([^{}]+)\}/g, (placeholder: string, name: string) =>
    Object.hasOwn(params, name) ? encodeURIComponent(String(params[name])) : placeholder,
  )
}

/**
 * Slot contributions of one slot, in catalog order. Non-download slots are
 * ignored so the host never renders an action it cannot execute.
 */
export function downloadActionsForSlot(
  catalog: BundleUiCatalog | null | undefined,
  slotName: string,
  params: Readonly<Record<string, string | number>> = {},
): BundleDownloadAction[] {
  const actions: BundleDownloadAction[] = []
  for (const bundle of catalogBundles(catalog)) {
    const slots = Array.isArray(bundle.slots) ? bundle.slots : []
    for (const slot of slots) {
      if (slot.slot !== slotName || slot.kind !== "download" || !slot.path) continue
      actions.push({
        bundleId: bundle.id,
        version: bundle.version,
        action: slot.action,
        label: slot.label?.trim() || slot.action,
        path: fillDownloadPath(slot.path, params),
      })
    }
  }
  return actions
}

/**
 * Keep the legacy export file naming: the precision query wins over the
 * action id, so slot actions still download `<experiment>-fp32.zip` etc.
 */
export function actionDownloadName(
  experimentName: string | null | undefined,
  action: BundleDownloadAction,
): string {
  let precision: string | null = null
  try {
    precision = new URL(action.path, "http://bundle.invalid").searchParams.get("precision")
  } catch {
    precision = null
  }
  return `${experimentName?.trim() || "model"}-${precision ?? action.action}.zip`
}

function toError(reason: unknown): Error {
  const detail = reason instanceof Error ? reason.message : String(reason)
  return new Error(`无法加载捆绑包页面：${detail}`)
}

/**
 * Host the mounted page module. Styles are injected before the import, the
 * module's default export receives a host-owned root, and the returned
 * cleanup runs on unmount or retry.
 */
export function BundlePageHost({
  entry,
  loadModule = loadBundleModule,
}: {
  entry: BundlePageEntry
  loadModule?: BundleModuleLoader
}) {
  const { page } = entry
  const rootRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<Error | null>(null)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  usePageTitle(page.title)

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the explicit retry trigger.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let cancelled = false
    let cleanup: (() => void) | undefined
    const links: HTMLLinkElement[] = []
    setError(null)
    setReady(false)
    root.replaceChildren()

    for (const href of page.styles ?? []) {
      const link = document.createElement("link")
      link.rel = "stylesheet"
      link.href = href
      link.dataset.bundlePage = page.path
      document.head.append(link)
      links.push(link)
    }

    void (async () => {
      try {
        const module = await loadModule(page.url)
        if (cancelled) return
        if (typeof module.default !== "function") {
          throw new Error("模块缺少默认挂载入口。")
        }
        const result = module.default(root)
        cleanup = typeof result === "function" ? result : undefined
        if (!cancelled) setReady(true)
      } catch (reason) {
        if (cancelled) return
        root.replaceChildren()
        setError(toError(reason))
      }
    })()

    return () => {
      cancelled = true
      cleanup?.()
      root.replaceChildren()
      for (const link of links) link.remove()
    }
  }, [attempt, loadModule, page.path, page.styles, page.url])

  return (
    <PageShell>
      <PageHeader
        title={page.title}
        description={`来自捆绑包 ${entry.bundleId} · v${entry.version}`}
        meta={ready ? "外部界面模块" : "正在准备界面模块"}
      />
      <ErrorNotice error={error} onRetry={() => setAttempt((value) => value + 1)} />
      {!ready && !error && <Loading label="正在加载捆绑包页面" />}
      <div ref={rootRef} className="min-w-0" data-bundle-page={page.path} />
    </PageShell>
  )
}

/**
 * Catch-all outlet for catalog pages. The catalog overlays the host route
 * table: a failure to fetch it must leave unknown addresses on the host's
 * 404 page instead of blocking the application.
 */
export function BundlePageRoute({ loadModule }: { loadModule?: BundleModuleLoader }) {
  const location = useLocation()
  const catalog = useBundleUiCatalog()
  if (catalog.isPending) return <Loading label="正在加载捆绑包页面" />
  const entry = findBundlePage(catalog.data, location.pathname)
  if (!entry) return <NotFound />
  return <BundlePageHost entry={entry} loadModule={loadModule} />
}
