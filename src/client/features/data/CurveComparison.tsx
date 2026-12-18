import { useQueryClient } from "@tanstack/react-query"
import { App, Button } from "antd"
import { ChartSpline, Minus, Plus, X } from "lucide-react"
import { useState } from "react"
import { defaultQuery, type IndexedFile } from "../../../contracts/http/data"
import { comparisonLimit } from "../../../contracts/http/signals"
import { filesQuery } from "./queries"

interface ComparisonProps {
  sourceId: string
  selected: number
  busy: boolean
  onPreview: (files: IndexedFile[]) => void
}

/** Transient comparisons belong to this directory view, independent of the saved dataset selection. */
export function useCurveComparison({ sourceId, selected, busy, onPreview }: ComparisonProps) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const [picks, setPicks] = useState<IndexedFile[]>()
  const [resolving, setResolving] = useState(false)
  const canPreviewSelection = selected > 0 && selected <= comparisonLimit

  async function previewSelection() {
    setResolving(true)
    try {
      const page = await cache.fetchQuery({
        ...filesQuery(sourceId, { ...defaultQuery, filter: "selected" }),
        staleTime: 0,
      })
      if (!page.total || page.items.length !== page.total || page.total > comparisonLimit) {
        await cache.invalidateQueries({ queryKey: ["library"] })
        message.warning(`选择已变化，请选择 1 至 ${comparisonLimit} 个文件或单独挑选对比。`)
        return
      }
      onPreview(page.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : "获取已选文件失败。")
    } finally {
      setResolving(false)
    }
  }

  const remove = (id: string) => setPicks((items) => items?.filter((file) => file.id !== id))
  const add = (file: IndexedFile) =>
    setPicks((items = []) =>
      items.length >= comparisonLimit || items.some((item) => item.id === file.id) ? items : [...items, file],
    )

  const action = picks ? (
    <Button icon={<ChartSpline size={15} />} disabled={!picks.length} onClick={() => onPreview(picks)}>
      {picks.length === 1 ? "查看曲线" : "对比曲线"}（{picks.length}）
    </Button>
  ) : canPreviewSelection ? (
    <Button icon={<ChartSpline size={15} />} disabled={busy} loading={resolving} onClick={previewSelection}>
      {selected === 1 ? "查看已选" : "对比已选"}
    </Button>
  ) : (
    <Button
      icon={<ChartSpline size={15} />}
      title={`用文件旁的加号挑选最多 ${comparisonLimit} 个文件，保留已有勾选`}
      onClick={() => setPicks([])}
    >
      挑选对比
    </Button>
  )

  const tray = picks && (
    <section className="curve-picks" aria-label="临时对比">
      <strong>
        临时对比 {picks.length}/{comparisonLimit}
      </strong>
      {picks.length ? (
        <div className="curve-pick-items">
          {picks.map((file) => (
            <Button
              key={file.id}
              size="small"
              title={`移出对比 · ${file.group}/${file.name}`}
              aria-label={`移出对比 ${file.group}/${file.name}`}
              onClick={() => remove(file.id)}
            >
              <span className="truncate">
                {file.group}/{file.name.replace(/\.pkl$/i, "")}
              </span>
              <X size={13} />
            </Button>
          ))}
        </div>
      ) : (
        <span className="context">点击文件旁的加号，可跨页挑选，不影响数据集勾选。</span>
      )}
      <Button size="small" type="text" onClick={() => setPicks(undefined)} title="清空临时对比，保留数据集勾选">
        退出对比
      </Button>
    </section>
  )

  function tools(file: IndexedFile) {
    const included = picks?.some((item) => file.id === item.id) ?? false
    const full = !included && picks?.length === comparisonLimit
    return (
      <>
        <Button
          type="text"
          size="small"
          icon={<ChartSpline size={16} />}
          aria-label={`查看 ${file.name} 曲线`}
          title="直接读取并查看曲线，请只打开可信的 PKL"
          onClick={() => onPreview([file])}
        />
        <Button
          type={included ? "primary" : "text"}
          size="small"
          icon={included ? <Minus size={15} /> : <Plus size={15} />}
          aria-pressed={included}
          aria-label={`${included ? "移出" : "加入"}临时对比 ${file.group}/${file.name}`}
          title={
            full ? `一次最多对比 ${comparisonLimit} 个文件` : included ? "移出临时对比" : "加入临时对比，保留数据集勾选"
          }
          disabled={full}
          onClick={() => (included ? remove(file.id) : add(file))}
        />
      </>
    )
  }

  return { action, tray, tools }
}
