import { ChevronLeft, ChevronRight } from "lucide-react"
import { isValidElement, type ReactNode, useEffect, useMemo, useState } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom"
import remarkGfm from "remark-gfm"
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

// One lazy module per markdown page; the key matches the manifest `file` field.
const guideSources = import.meta.glob<string>("../content/guide/*.md", {
  query: "?raw",
  import: "default",
})

type TocItem = { id: string; text: string; level: 2 | 3 }

function slugify(text: string): string {
  return text
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
}

function plainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(plainText).join("")
  if (isValidElement<{ children?: ReactNode }>(node)) return plainText(node.props.children)
  return ""
}

function extractToc(markdown: string): TocItem[] {
  return markdown.split("\n").flatMap((line) => {
    const match = /^(##|###)\s+(.+)$/.exec(line)
    if (!match) return []
    const text = match[2].replace(/[*_`]/g, "").trim()
    return [{ id: slugify(text), text, level: match[1].length as 2 | 3 }]
  })
}

const markdownComponents: Components = {
  h2: ({ children }) => (
    <h2
      id={slugify(plainText(children))}
      className="mt-8 mb-3 scroll-mt-6 border-b border-border pb-2 text-base font-semibold first:mt-0"
    >
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 id={slugify(plainText(children))} className="mt-6 mb-2 scroll-mt-6 text-sm font-semibold">
      {children}
    </h3>
  ),
  p: ({ children }) => <p className="my-3">{children}</p>,
  ul: ({ children }) => <ul className="my-3 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-3 list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li className="my-1">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-2 border-border pl-4 text-muted-foreground">{children}</blockquote>
  ),
  hr: () => <hr className="my-8 border-border" />,
  a: ({ href, children }) => {
    const external = Boolean(href?.startsWith("http"))
    return (
      <a
        href={href}
        className="font-medium text-primary underline-offset-4 hover:underline"
        target={external ? "_blank" : undefined}
        rel={external ? "noopener noreferrer" : undefined}
      >
        {children}
      </a>
    )
  },
  img: ({ alt, node: _node, src, ...props }) => (
    <a
      href={src}
      target="_blank"
      rel="noreferrer"
      title="打开原图"
      aria-label={alt ? `打开原图：${alt}` : "打开原图"}
      className="my-5 block"
    >
      <img
        {...props}
        src={src}
        alt={alt ?? ""}
        loading="lazy"
        className="block h-auto max-w-full rounded-lg border border-border bg-muted"
      />
    </a>
  ),
  pre: ({ children }) => (
    <pre className="my-4 overflow-x-auto rounded-lg border border-border bg-muted/60 p-3 text-xs">
      {children}
    </pre>
  ),
  code: ({ className, children }) =>
    className ? (
      <code className="font-mono text-xs">{children}</code>
    ) : (
      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[12px]">{children}</code>
    ),
  table: ({ children }) => (
    <div className="my-4 overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-muted/40">{children}</thead>,
  th: ({ children }) => (
    <th className="border-b border-border px-3 py-2 text-left text-xs font-medium text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-b border-border px-3 py-2 last:border-b-0">{children}</td>,
}

/** `/guide` redirects to the first page; legacy `#anchor` hashes map by manifest. */
export function GuideIndex() {
  const anchor = decodeURIComponent(useLocation().hash.replace(/^#/, ""))
  const slug = guideSlugForAnchor(anchor) ?? guidePages[0].slug
  return <Navigate to={`/guide/${slug}`} replace />
}

function useGuideSource(meta: GuidePageMeta): string | undefined {
  const key = `../content/guide/${meta.file}`
  const load = guideSources[key]
  const [source, setSource] = useState<string>()
  useEffect(() => {
    setSource(undefined)
    if (!load) return
    let cancelled = false
    void load().then((text) => {
      if (!cancelled) setSource(text)
    })
    return () => {
      cancelled = true
    }
  }, [load])
  return source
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

function GuideToc({ toc }: { toc: TocItem[] }) {
  if (toc.length === 0) return null
  return (
    <nav
      aria-label="本页目录"
      className="sticky top-8 hidden rounded-lg border border-border bg-muted/20 p-3 xl:block"
    >
      <p className="mb-2 px-2 text-xs font-medium text-muted-foreground">本页目录</p>
      <div className="flex max-h-[calc(100dvh-8rem)] flex-col gap-0.5 overflow-y-auto">
        {toc.map((item) => (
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
  // Remounting per page resets the scroll and the async source state.
  return <GuideArticle key={meta.slug} meta={meta} />
}

function GuideArticle({ meta }: { meta: GuidePageMeta }) {
  const source = useGuideSource(meta)
  const toc = useMemo(() => (source ? extractToc(source) : []), [source])
  const anchor = useLocation().hash

  useEffect(() => {
    if (!source) return
    const anchorId = anchor ? decodeURIComponent(anchor.slice(1)) : null
    const target = anchorId ? document.getElementById(anchorId) : null
    if (target) {
      target.scrollIntoView()
    } else {
      window.scrollTo(0, 0)
    }
  }, [source, anchor])

  return (
    <PageShell>
      <PageHeader title={meta.title} description="按任务查阅；左侧选择章节，底部翻页。" />
      <GuidePageSelect meta={meta} />
      <div className="grid justify-center gap-8 lg:grid-cols-[200px_minmax(0,760px)] xl:grid-cols-[200px_minmax(0,760px)_200px]">
        <div className="hidden self-start lg:sticky lg:top-8 lg:block">
          <GuideRail current={meta} />
        </div>
        {source ? (
          <article className="min-w-0 max-w-[760px] text-[15px] leading-[1.7] text-foreground">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
              {source}
            </ReactMarkdown>
          </article>
        ) : (
          <Loading label="正在加载指南" />
        )}
        <GuideToc toc={toc} />
      </div>
      <GuidePager meta={meta} />
    </PageShell>
  )
}

export default GuideRoute
