import { ChevronLeft, ChevronRight } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom"
import { NotFound } from "@/app/not-found"
import { Loading } from "@/components/common"
import { PageHeader, PageShell } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  type GuidePageMeta,
  guideChapters,
  guidePageBySlug,
  guidePages,
  guideSlugForAnchor,
} from "@/content/guide/manifest"

// One lazy module per markdown page, rendered to HTML at build time by the
// guide-markdown Vite plugin; the key matches the manifest `file` field.
const guideModules = import.meta.glob<{ html: string; headings: GuidePageHeadings }>(
  "../content/guide/*.md",
  { query: "?guide", import: "default" },
)

type GuidePageHeadings = { id: string; text: string; level: 2 | 3 }[]

/** `/guide` redirects to the first page; legacy `#anchor` hashes map by manifest. */
export function GuideIndex() {
  const anchor = decodeURIComponent(useLocation().hash.replace(/^#/, ""))
  const slug = guideSlugForAnchor(anchor) ?? guidePages[0].slug
  return <Navigate to={`/guide/${slug}`} replace />
}

function useGuideModule(meta: GuidePageMeta): { html: string; headings: GuidePageHeadings } | undefined {
  const load = guideModules[`../content/guide/${meta.file}`]
  const [module, setModule] = useState<{ html: string; headings: GuidePageHeadings }>()
  useEffect(() => {
    setModule(undefined)
    if (!load) return
    let cancelled = false
    void load().then((next) => {
      if (!cancelled) setModule(next)
    })
    return () => {
      cancelled = true
    }
  }, [load])
  return module
}

function GuideRail({ current }: { current: GuidePageMeta }) {
  return (
    <nav aria-label="指南页面" className="flex min-w-0 flex-col gap-5 text-sm">
      {guideChapters.map((chapter) => {
        const pages = guidePages.filter((page) => page.chapter === chapter)
        if (pages.length === 0) return null
        return (
          <div key={chapter}>
            <p className="mb-1 px-2 text-xs font-semibold text-muted-foreground">{chapter}</p>
            <ul className="flex flex-col gap-0.5">
              {pages.map((page) => {
                const active = page.slug === current.slug
                return (
                  <li key={page.slug}>
                    <Link
                      to={`/guide/${page.slug}`}
                      aria-current={active ? "page" : undefined}
                      title={page.title}
                      className={
                        active
                          ? "block rounded-md bg-accent px-2 py-1 font-medium text-accent-foreground"
                          : "block rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                      }
                    >
                      {page.title}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}

function GuideToc({ headings }: { headings: GuidePageHeadings }) {
  if (headings.length === 0) return null
  return (
    <nav
      aria-label="本页目录"
      className="sticky top-8 hidden rounded-lg border border-border bg-muted/20 p-3 xl:block"
    >
      <p className="mb-2 px-2 text-xs font-medium text-muted-foreground">本页目录</p>
      <div className="flex max-h-[calc(100dvh-8rem)] flex-col gap-0.5 overflow-y-auto">
        {headings.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            className={
              item.level === 3
                ? "rounded px-2 py-1 pl-4 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                : "rounded px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            }
          >
            {item.text}
          </a>
        ))}
      </div>
    </nav>
  )
}

function GuidePager({ meta }: { meta: GuidePageMeta }) {
  const index = guidePages.findIndex((page) => page.slug === meta.slug)
  const prev = guidePages[index - 1]
  const next = guidePages[index + 1]
  const buttonClass = "max-w-[40%] justify-start"
  return (
    <nav
      aria-label="指南翻页"
      className="flex items-center justify-between gap-3 border-t border-border pt-4"
    >
      {prev ? (
        <Button asChild variant="outline" size="sm" className={buttonClass}>
          <Link to={`/guide/${prev.slug}`} rel="prev" className="min-w-0">
            <ChevronLeft aria-hidden="true" />
            <span className="truncate">{prev.title}</span>
          </Link>
        </Button>
      ) : (
        <span />
      )}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        第 {index + 1} / {guidePages.length} 页
      </span>
      {next ? (
        <Button asChild variant="outline" size="sm" className={`${buttonClass} justify-end`}>
          <Link to={`/guide/${next.slug}`} rel="next" className="min-w-0 flex-row-reverse">
            <ChevronRight aria-hidden="true" />
            <span className="truncate">{next.title}</span>
          </Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  )
}

function GuidePageSelect({ meta }: { meta: GuidePageMeta }) {
  const navigate = useNavigate()
  return (
    <NativeSelect
      aria-label="指南页面"
      className="w-full lg:hidden"
      value={meta.slug}
      onChange={(event) => {
        navigate(`/guide/${event.target.value}`)
      }}
    >
      {guidePages.map((page) => (
        <NativeSelectOption key={page.slug} value={page.slug}>
          {page.title}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}

/** `/guide/:slug`; an unknown slug renders the shared 404 page. */
export function GuideRoute() {
  const params = useParams()
  const meta = guidePageBySlug(params.slug)
  if (!meta) return <NotFound />
  // Remounting per page resets the scroll and the async module state.
  return <GuideArticle key={meta.slug} meta={meta} />
}

function GuideArticle({ meta }: { meta: GuidePageMeta }) {
  const module = useGuideModule(meta)
  const headings = useMemo(() => module?.headings ?? [], [module])
  const navigate = useNavigate()
  const anchor = useLocation().hash
  const articleRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!module) return
    const anchorId = anchor ? decodeURIComponent(anchor.slice(1)) : null
    const target = anchorId ? document.getElementById(anchorId) : null
    if (target) {
      target.scrollIntoView()
    } else {
      window.scrollTo(0, 0)
    }
  }, [module, anchor])

  // Markdown is rendered at build time; route /guide links through the router
  // so cross-page references do not trigger a full document load.
  useEffect(() => {
    const article = articleRef.current
    if (!module || !article) return
    function onClick(event: globalThis.MouseEvent) {
      const link = (event.target as HTMLElement).closest("a")
      const href = link?.getAttribute("href")
      if (link && href?.startsWith("/guide")) {
        event.preventDefault()
        navigate(href)
      }
    }
    article.addEventListener("click", onClick)
    return () => article.removeEventListener("click", onClick)
  }, [module, navigate])

  return (
    <PageShell>
      <PageHeader title={meta.title} description="按任务查阅；左侧选择章节，底部翻页。" />
      <GuidePageSelect meta={meta} />
      <div className="grid justify-center gap-8 lg:grid-cols-[200px_minmax(0,760px)] xl:grid-cols-[200px_minmax(0,760px)_200px]">
        <div className="hidden self-start lg:sticky lg:top-8 lg:block">
          <GuideRail current={meta} />
        </div>
        {module ? (
          <div
            ref={articleRef}
            className="guide-prose min-w-0 max-w-[760px] text-[15px] leading-[1.7] text-foreground"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: first-party HTML rendered from our own guide markdown at build time
            dangerouslySetInnerHTML={{ __html: module.html }}
          />
        ) : (
          <Loading label="正在加载指南" />
        )}
        <GuideToc headings={headings} />
      </div>
      <GuidePager meta={meta} />
    </PageShell>
  )
}

export default GuideRoute
