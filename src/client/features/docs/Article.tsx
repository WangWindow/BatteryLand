import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Image, Spin } from "antd"
import type { Root, RootContent } from "hast"
import { toJsxRuntime } from "hast-util-to-jsx-runtime"
import { ArrowUpRight, Copy, Maximize2 } from "lucide-react"
import {
  type ComponentProps,
  isValidElement,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { Fragment, jsx, jsxs } from "react/jsx-runtime"
import { createPortal } from "react-dom"
import { type GuidePage, guideLink } from "../../../contracts/http/guide"
import { request } from "../../api/http"
import { isPage, type Page } from "../../workbench/navigation"
import { guideEnvironment } from "../../workbench/pages"
import { openSettings } from "../../workbench/settingsLocation"
import { readingPosition } from "./location"

function headingText(node: RootContent): string {
  if (node.type === "text") return node.value
  return node.type === "element" ? node.children.map(headingText).join("") : ""
}

interface OutlineProps {
  article: RefObject<HTMLElement | null>
  tree: Root
  page: string
  heading: string
}

function Outline({ article, tree, page, heading }: OutlineProps) {
  const [active, setActive] = useState(heading)
  useLayoutEffect(() => {
    const body = article.current
    const copy = body?.querySelector(".guide-copy")
    if (!body || !copy) return
    const headings = Array.from(copy.querySelectorAll("h2[id],h3[id]"))
    if (headings.length < 2) return
    const follow = () => {
      const top = body.getBoundingClientRect().top + 42
      const atEnd = body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2
      const current = atEnd ? headings.at(-1) : headings.findLast((el) => el.getBoundingClientRect().top <= top)
      setActive(current?.id ?? "")
    }
    const observer = new ResizeObserver(follow)
    observer.observe(copy)
    body.addEventListener("scroll", follow)
    return () => {
      observer.disconnect()
      body.removeEventListener("scroll", follow)
    }
  }, [article])

  const links = tree.children.flatMap((node) => {
    if (node.type !== "element" || !["h2", "h3"].includes(node.tagName) || !node.properties.id) return []
    const id = String(node.properties.id)
    return (
      <a
        key={id}
        className={node.tagName === "h3" ? "tree-branch" : undefined}
        href={guideLink(page, id)}
        aria-current={id === active ? "location" : undefined}
        onClick={() => {
          if (heading === id) article.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: "start" })
        }}
      >
        {headingText(node)}
      </a>
    )
  })
  if (links.length < 2) return null
  return (
    <nav className="guide-outline" aria-label="本页内容">
      <strong>本页内容</strong>
      {links}
    </nav>
  )
}

function Illustration({ src, alt, title }: ComponentProps<"img">) {
  const [open, setOpen] = useState(false)
  if (typeof src !== "string") return null
  const file = new URL(src, location.href).searchParams.get("file")
  const density = file?.match(/@([234]x)\.\w+$/)?.[1]
  return (
    <>
      <span className="guide-illustration">
        <button
          type="button"
          className="guide-figure"
          onClick={() => setOpen(true)}
          title="查看原图"
          aria-label={`放大查看 ${alt || "插图"}`}
        >
          <img
            src={density ? undefined : src}
            srcSet={density ? `${src} ${density}` : undefined}
            alt={alt}
            loading="lazy"
            decoding="async"
          />
          <Maximize2 className="guide-zoom" size={16} aria-hidden="true" />
        </button>
        {title && <span className="guide-caption">{title}</span>}
      </span>
      {open &&
        createPortal(
          <Image
            styles={{ root: { display: "none" } }}
            src={src}
            alt={alt}
            preview={{ open, onOpenChange: setOpen }}
          />,
          document.body,
        )}
    </>
  )
}

function CodeBlock({ children }: ComponentProps<"pre">) {
  const language = isValidElement<ComponentProps<"code">>(children)
    ? children.props.className?.match(/\blanguage-([\w+-]+)/)?.[1]
    : undefined
  const box = useRef<HTMLPreElement>(null)
  const { message } = App.useApp()
  const copy = async () => {
    const code = box.current?.textContent
    if (!code) return
    try {
      await navigator.clipboard.writeText(code.replace(/\n$/, ""))
      void message.success("已复制代码")
    } catch {
      if (box.current) window.getSelection()?.selectAllChildren(box.current)
      void message.info("代码已选中，请手动复制。")
    }
  }
  return (
    <div className="guide-code" data-language={language}>
      <pre ref={box}>{children}</pre>
      <Button
        type="text"
        size="small"
        icon={<Copy size={14} />}
        title="复制代码"
        aria-label="复制代码"
        onClick={() => void copy()}
      />
    </div>
  )
}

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
    <div className="guide-content">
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
                img: Illustration,
                pre: CodeBlock,
                table: ({ children }: ComponentProps<"table">) => (
                  <div className="guide-table">
                    <table>{children}</table>
                  </div>
                ),
                "open-page": ({ page, children }: { page?: string; children?: ReactNode }) => (
                  <Button
                    type="default"
                    className="guide-open"
                    icon={<ArrowUpRight size={15} />}
                    iconPlacement="end"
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
      {data && !keyword && (
        <Outline key={chapter.revision} article={ref} tree={data} page={chapter.id} heading={heading} />
      )}
    </div>
  )
}
