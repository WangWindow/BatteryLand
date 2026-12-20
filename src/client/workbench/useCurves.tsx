import { App } from "antd"
import { ChartSpline } from "lucide-react"
import { useEffect, useState } from "react"
import type { IndexedFile, Library } from "../../contracts/http/data"
import type { CurveFile, CycleTarget } from "../features/data/measurements"
import { AsyncView } from "../ui/AsyncView"
import { feature } from "../ui/feature"
import type { WorkTab } from "./EditorGroups"

const Curves = feature(() => import("../features/data/Curves"))

interface CurveTab {
  id: string
  node: HTMLDivElement
  sourceId: string
  scannedAt: number
  files: CurveFile[]
  jump?: CycleTarget
  expected?: string
}

export function useCurves(library: Library, dark: boolean, activate: (id: string, sourceId: string) => void) {
  const { message } = App.useApp()
  const [open, setOpen] = useState<CurveTab[]>([])
  useEffect(() => {
    const current = open.filter((tab) =>
      tab.files.every((file) => library.sources.some((s) => s.id === file.sourceId && s.scannedAt === file.scannedAt)),
    )
    if (current.length !== open.length) setOpen(current)
  }, [library.sources, open])

  const close = (id: string) => setOpen((items) => items.filter((t) => t.id !== id))
  const preview = (files: IndexedFile[], origin: string | undefined, initialCycle?: number, expected?: string) => {
    const target = library.sources.find((s) => s.id === origin)
    if (!target) {
      message.warning("数据源已移除。历史预测仍可在实验结果中查看。")
      return
    }
    const first = files[0]
    if (!first) return
    const jump = initialCycle === undefined ? undefined : { id: first.id, index: initialCycle }
    const previous = open.find(
      (t) =>
        t.sourceId === target.id &&
        t.scannedAt === target.scannedAt &&
        t.expected === expected &&
        files.length === t.files.length &&
        files.every((f, i) => t.files[i]?.sourceId === target.id && t.files[i]?.id === f.id),
    )
    if (previous) {
      if (jump) setOpen((items) => items.map((tab) => (tab.id === previous.id ? { ...tab, jump } : tab)))
      return activate(previous.id, previous.sourceId)
    }
    if (open.length >= 6) {
      message.info("已打开 6 组曲线。请先关闭不再使用的曲线标签。")
      return
    }
    const id = crypto.randomUUID()
    setOpen((items) => [
      ...items,
      {
        id,
        node: document.createElement("div"),
        sourceId: target.id,
        scannedAt: target.scannedAt,
        files: files.map((file) => ({ ...file, sourceId: target.id, scannedAt: target.scannedAt, expected })),
        jump,
        expected,
      },
    ])
    activate(id, target.id)
  }
  const update = (id: string, files: CurveFile[]) => {
    const first = files[0]
    if (!first) return close(id)
    setOpen((items) =>
      items.map((tab) => {
        if (tab.id !== id) return tab
        return {
          ...tab,
          files,
          sourceId: first.sourceId,
          scannedAt: first.scannedAt,
          expected: first.expected,
          jump: first === tab.files[0] ? tab.jump : undefined,
        }
      }),
    )
    activate(id, first.sourceId)
  }
  const tabs: WorkTab[] = open.map((tab) => {
    const { id, files, jump } = tab
    const name = files[0]?.name.replace(/\.pkl$/i, "") ?? "电芯曲线"
    const title = files
      .map((file) => {
        const source = library.sources.find((item) => item.id === file.sourceId)
        return [source?.name, file.group, file.name].filter(Boolean).join("/")
      })
      .join("\n")
    return {
      key: id,
      label: (
        <span className="tab-label truncate" title={title}>
          {files.length > 1 ? `对比 ${files.length} · ` : ""}
          {name}
        </span>
      ),
      icon: <ChartSpline size={15} />,
      destroyOnHidden: true,
      panel: {
        node: tab.node,
        view: (visible) => (
          <AsyncView label="电芯曲线">
            <Curves
              key={id}
              tabId={id}
              sources={library.sources}
              onUpdate={(next) => update(id, next)}
              files={files}
              dark={dark}
              jump={jump}
              active={visible}
            />
          </AsyncView>
        ),
      },
    }
  })
  return { open, tabs, preview, close }
}
