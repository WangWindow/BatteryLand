import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Spin } from "antd"
import type { Root } from "hast"
import { toJsxRuntime } from "hast-util-to-jsx-runtime"
import { ArrowUpRight } from "lucide-react"
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef } from "react"
import { Fragment, jsx, jsxs } from "react/jsx-runtime"
import type { GuidePage } from "../../../contracts/http/guide"
import { request } from "../../api/http"
import { isPage, type Page } from "../../workbench/navigation"
import { guideEnvironment } from "../../workbench/pages"
import { openSettings } from "../../workbench/settingsLocation"
import { readingPosition } from "./location"

function Link({ href, children }: ComponentProps<"a">) {
  if (href?.startsWith("#docs/")) return <a href={href}>{children}</a>
  if (href?.startsWith("https://"))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" title="打开外部参考资料">
        {children}
        <ArrowUpRight size={13} />
      </a>
    )
  return <span>{children}</span>
}

/** Highlight live DOM ranges without replacing the nodes managed by React or MDX components. */
function highlight(body: HTMLElement, keyword: string, index: number) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const ranges: Range[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    const value = text.data.toLowerCase()
    for (let i = value.indexOf(keyword); i >= 0; i = value.indexOf(keyword, i + keyword.length)) {
      const hit = document.createRange()
      hit.setStart(text, i)
      hit.setEnd(text, i + keyword.length)
      ranges.push(hit)
    }
  }
  const current = ranges[index]
  if (current) {
    body.scrollTop += current.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 3
  }
  if (!CSS.highlights || typeof Highlight === "undefined") return
  CSS.highlights.set("guide-results", new Highlight(...ranges))
  if (current) CSS.highlights.set("guide-current", new Highlight(current))
  return () => {
    CSS.highlights.delete("guide-results")
    CSS.highlights.delete("guide-current")
  }
}

interface Props {
  chapter: GuidePage
  keyword: string
  occurrence: number
  heading: string
  onPage: (page: Page) => void
  children: ReactNode
}

export function Article({ chapter, keyword, occurrence, heading, onPage, children }: Props) {
  const ref = useRef<HTMLElement>(null)
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["guide", "article", chapter.id, chapter.revision],
    queryFn: ({ signal }) => request<Root>(`guide/article?id=${encodeURIComponent(chapter.id)}`, { signal }),
    enabled: !chapter.error,
    staleTime: Infinity,
    retry: false,
  })
  useLayoutEffect(() => {
    const body = ref.current
    if (!body || !data) return
    if (keyword) return highlight(body, keyword, occurrence)
    body.scrollTop = readingPosition.id === chapter.id ? readingPosition.top : 0
    if (heading) body.querySelector(`#${CSS.escape(heading)}`)?.scrollIntoView({ block: "start" })
    readingPosition.id = chapter.id
    return () => {
      readingPosition.top = body.scrollTop
    }
  }, [chapter.id, keyword, occurrence, heading, data])
  return (
    <article className="guide-article" aria-label={chapter.title} ref={ref}>
      <div className="guide-copy">
        {chapter.error || error ? (
          <Alert
            type="error"
            title={chapter.error ?? error?.message}
            action={!chapter.error && <Button onClick={() => void refetch()}>重试</Button>}
          />
        ) : isLoading ? (
          <Spin />
        ) : (
          data &&
          toJsxRuntime(data, {
            Fragment,
            jsx,
            jsxs,
            components: {
              a: Link,
              "open-page": ({ page, children }: { page?: string; children?: ReactNode }) => (
                <Button
                  type="primary"
                  onClick={() => {
                    if (!page) return
                    if (isPage(page)) return onPage(page)
                    const environment = guideEnvironment(page)
                    if (environment) openSettings(environment)
                  }}
                >
                  {children}
                </Button>
              ),
            },
          })
        )}
        {children}
      </div>
    </article>
  )
}
