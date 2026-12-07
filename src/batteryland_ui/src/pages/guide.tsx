import { isValidElement, type ReactNode, useMemo } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { PageHeader, PageShell } from "@/components/layout"
import guideSource from "@/content/guide.md?raw"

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

export default function GuidePage() {
  const toc = useMemo(() => extractToc(guideSource), [])
  return (
    <PageShell>
      <PageHeader title="使用指南" description="按任务了解数据、实验、调度和分析功能。" />
      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_220px]">
        <article className="min-w-0 max-w-[760px] text-[15px] leading-[1.7] text-foreground xl:order-1">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {guideSource}
          </ReactMarkdown>
        </article>
        {toc.length > 0 && (
          <aside className="order-first hidden min-w-0 xl:order-2 xl:block">
            <nav
              aria-label="本页目录"
              className="rounded-lg border border-border bg-muted/20 p-3 xl:sticky xl:top-6"
            >
              <p className="mb-2 px-2 text-xs font-medium text-muted-foreground">本页目录</p>
              <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto xl:max-h-[calc(100dvh-3rem)]">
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
          </aside>
        )}
      </div>
    </PageShell>
  )
}
