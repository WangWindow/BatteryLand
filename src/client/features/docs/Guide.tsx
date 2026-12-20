import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Input, Spin } from "antd"
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, ChevronUp, Menu, RefreshCw, Search } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { type GuidePage, guideLink, guideParent } from "../../../contracts/http/guide"
import { request } from "../../api/http"
import { AsyncView } from "../../ui/AsyncView"
import { DownloadFile } from "../../ui/DownloadFile"
import { type Page, useNarrowWindow } from "../../workbench/navigation"
import { Article } from "./Article"
import { type Entry, GuideTree } from "./GuideTree"
import { openGuide } from "./location"
import "./guide.css"

interface Props {
  host: HTMLElement | null
  version: string
  location: { id: string; heading: string }
  onReturn: () => void
  onMenu: () => void
  onPick: () => void
  onPage: (page: Page) => void
}

function results(pages: GuidePage[], keyword: string) {
  let total = 0
  const entries: Entry[] = []
  for (const page of pages) {
    const count = keyword ? (page.text ?? "").toLowerCase().split(keyword).length - 1 : 0
    if (keyword && !count) continue
    entries.push({ page, count, offset: total })
    total += count
  }
  return { entries, total }
}

function parents(pages: GuidePage[], id: string) {
  const list: GuidePage[] = []
  let key = id
  while (key) {
    key = guideParent(key)
    const parent = pages.find((page) => page.id === key)
    if (parent) list.unshift(parent)
  }
  return list
}

export default function Guide({ host, version, location, onReturn, onMenu, onPick, onPage }: Props) {
  const [query, setQuery] = useState("")
  const [position, setPosition] = useState(0)
  const narrow = useNarrowWindow()
  const keyword = query.trim().toLowerCase()
  const search = !!keyword
  const {
    data: pages = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["guide", "pages", search],
    queryFn: ({ signal }) => request<GuidePage[]>(search ? "guide/pages?text=1" : "guide/pages", { signal }),
    refetchInterval: search ? false : 4000,
    retry: false,
  })
  const { entries, total } = useMemo(() => results(pages, keyword), [pages, keyword])
  const current = entries.find((entry) =>
    keyword
      ? position % total >= entry.offset && position % total < entry.offset + entry.count
      : entry.page.id === location.id,
  )
  const i = current ? pages.indexOf(current.page) : -1
  const prev = pages[i - 1]
  const next = pages[i + 1]
  const step = (delta: number) => {
    if (total) setPosition((position + total + delta) % total)
  }
  const clear = () => {
    setQuery("")
    setPosition(0)
  }
  useEffect(() => {
    const resetSearch = () => {
      setQuery("")
      setPosition(0)
    }
    window.addEventListener("hashchange", resetSearch)
    return () => window.removeEventListener("hashchange", resetSearch)
  }, [])
  if (isLoading && !search)
    return (
      <div className="center">
        <Spin />
        正在加载文档…
      </div>
    )
  if (error && !search)
    return (
      <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重新加载</Button>} />
    )
  return (
    <section className="guide" aria-label="BatteryLand 文档">
      {host &&
        createPortal(
          <GuideTree
            entries={entries}
            selected={current?.page.id}
            filter={!!keyword}
            onPick={(entry) => {
              if (keyword) setPosition(entry.offset)
              else openGuide(entry.page.id)
              onPick()
            }}
          />,
          host,
        )}
      <div className="guide-tools">
        <Button
          type="text"
          icon={<ArrowLeft size={16} />}
          aria-label="返回工作台"
          title="返回工作台"
          onClick={onReturn}
        >
          {!narrow && "返回工作台"}
        </Button>
        {narrow && <Button type="text" aria-label="文档目录" icon={<Menu size={16} />} onClick={onMenu} />}
        <Input
          allowClear
          prefix={<Search size={15} />}
          value={query}
          aria-label="搜索全部文档"
          placeholder="搜索全部文档"
          maxLength={100}
          onChange={(e) => {
            setQuery(e.target.value)
            setPosition(0)
          }}
          onPressEnter={(e) => {
            if (!e.nativeEvent.isComposing) step(e.shiftKey ? -1 : 1)
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") clear()
          }}
        />
        {keyword && (
          <>
            <span className="context" role="status">
              {total ? `${(position % total) + 1} / ${total}` : "无匹配"}
            </span>
            <Button
              size="small"
              aria-label="上个匹配"
              title="上个匹配 (Shift+Enter)"
              disabled={!total}
              icon={<ChevronUp size={15} />}
              onClick={() => step(-1)}
            />
            <Button
              size="small"
              aria-label="下个匹配"
              title="下个匹配 (Enter)"
              disabled={!total}
              icon={<ChevronDown size={15} />}
              onClick={() => step(1)}
            />
          </>
        )}
        <span className="spacer" />
        <Button
          type="text"
          title="重新读取文档目录"
          aria-label="重新读取文档目录"
          icon={<RefreshCw size={15} />}
          onClick={() => void refetch()}
        />
        <DownloadFile path="guide/manual.zip" label="下载手册" name={`BatteryLand-${version}-manual.zip`} />
      </div>
      {error ? (
        <Alert type="error" title={error.message} />
      ) : isLoading ? (
        <Spin />
      ) : current ? (
        <>
          <nav className="guide-path" aria-label="文档路径">
            {parents(pages, current.page.id).map((page) => (
              <span key={page.id}>
                <a onClick={clear} href={guideLink(page.id)}>
                  {page.title}
                </a>
                <ChevronRight size={12} />
              </span>
            ))}
            <strong>{current.page.title}</strong>
            {keyword && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  openGuide(current.page.id)
                  clear()
                }}
              >
                查看本页
              </button>
            )}
          </nav>
          <AsyncView key={current.page.id} label={current.page.title}>
            <Article
              key={current.page.file}
              chapter={current.page}
              keyword={keyword}
              occurrence={(total ? position % total : 0) - current.offset}
              heading={location.heading}
              onPage={onPage}
            >
              <nav className="guide-neighbors" aria-label="相邻章节">
                {prev && (
                  <a href={guideLink(prev.id)} onClick={clear}>
                    <ArrowLeft size={15} /> {prev.title}
                  </a>
                )}
                <span className="spacer" />
                {next && (
                  <a href={guideLink(next.id)} onClick={clear}>
                    {next.title} <ArrowRight size={15} />
                  </a>
                )}
              </nav>
            </Article>
          </AsyncView>
        </>
      ) : (
        <div className="center">
          <Empty description={keyword ? "没有匹配的文档，试试更短的关键词。" : "此文档不在当前版本中。"}>
            <Button
              onClick={() => {
                clear()
                openGuide("")
              }}
            >
              文档首页
            </Button>
          </Empty>
        </div>
      )}
    </section>
  )
}
