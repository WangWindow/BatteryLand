import { SankeyChart } from "echarts/charts"
import { TooltipComponent } from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useRef } from "react"
import type { FileQuery, Source } from "../../contracts/http/data"
import { count } from "../ui/format"
import { palette } from "../ui/theme"

use([CanvasRenderer, SankeyChart, TooltipComponent])

interface CompositionProps {
  source: Source
  dark: boolean
  onBrowse: (options?: Partial<FileQuery>) => void
}

type Node = {
  name: string
  depth: number
  itemStyle: { color: string }
  label?: { position: "left" }
}

interface Edge {
  source: string
  target: string
  value: number
}

/** Keep filesystem names out of ECharts node IDs and HTML tooltip rendering. */
export default function Composition({ source, dark, onBrowse }: CompositionProps) {
  const element = useRef<HTMLDivElement>(null)
  const open = useRef(onBrowse)
  open.current = onBrowse
  useEffect(() => {
    if (!element.current) return
    const color = palette(dark)
    const chart = init(element.current)
    const names = new Map<string, string>()
    const actions = new Map<string, Partial<FileQuery>>()
    const nodes: Node[] = []
    const links: Edge[] = []
    const statuses = [
      { key: "matched", title: "有效标签", color: color.success },
      { key: "unmatched", title: "未匹配", color: color.warning },
      { key: "invalid", title: "值无效", color: color.danger },
    ] as const
    let total = 0
    for (const [index, group] of source.groups.entries()) {
      const id = `g${index}`
      names.set(id, group.name)
      actions.set(id, { group: group.name })
      nodes.push({ name: id, depth: 1, itemStyle: { color: color.accent } })
      links.push({ source: "root", target: id, value: group.files })
      total += group.files
      const values = {
        matched: group.matched,
        invalid: group.invalid,
        unmatched: group.files - group.matched - group.invalid,
      }
      for (const { key } of statuses) {
        if (values[key]) links.push({ source: id, target: key, value: values[key] })
      }
    }
    names.set("root", "全部文件")
    actions.set("root", {})
    nodes.push({ name: "root", depth: 0, itemStyle: { color: color.accent } })
    for (const { key, title, color } of statuses) {
      if (!links.some((link) => link.target === key)) continue
      names.set(key, title)
      actions.set(key, { filter: key })
      nodes.push({ name: key, depth: 2, label: { position: "left" }, itemStyle: { color } })
    }

    const chartLabel = (id: string) => names.get(id) ?? ""
    function draw() {
      const narrow = chart.getWidth() < 570
      chart.setOption({
        animation: false,
        tooltip: {
          renderMode: "richText",
          confine: true,
          backgroundColor: color.surface,
          borderColor: color.line,
          textStyle: { color: color.text, fontSize: 13 },
          formatter: ({ data }: { data: Node | Edge }) =>
            "source" in data
              ? `${chartLabel(data.source)} → ${chartLabel(data.target)}  ${count(data.value)} 个文件`
              : chartLabel(data.name),
        },
        series: [
          {
            type: "sankey",
            data: nodes,
            links,
            top: 10,
            bottom: 10,
            left: 8,
            right: 8,
            nodeGap: 16,
            nodeWidth: narrow ? 7 : 12,
            draggable: false,
            layoutIterations: 24,
            label: {
              color: color.text,
              fontSize: 12,
              width: narrow ? 80 : 176,
              overflow: "truncate",
              textBorderColor: color.surface,
              textBorderWidth: 3,
              formatter: ({ name, value }: { name: string; value: number }) => {
                if (name === "root") return narrow ? "" : `全部文件  ${count(total)}`
                if (narrow && actions.get(name)?.filter) return ""
                return narrow ? chartLabel(name) : `${chartLabel(name)}  ${count(value)}`
              },
            },
            lineStyle: { color: "gradient", opacity: dark ? 0.26 : 0.2, curveness: 0.52 },
            emphasis: { focus: "adjacency", lineStyle: { opacity: 0.55 } },
          },
        ],
      })
    }
    chart.on("click", ({ data }) => {
      const node = data as Node | Edge
      if ("source" in node) open.current({ ...actions.get(node.source), ...actions.get(node.target) })
      else open.current(actions.get(node.name))
    })
    draw()
    const observer = new ResizeObserver(() => {
      chart.resize()
      draw()
    })
    observer.observe(element.current)
    return () => {
      observer.disconnect()
      chart.dispose()
    }
  }, [source, dark])
  return <div className="composition" ref={element} style={{ height: Math.max(280, source.groups.length * 27) }} />
}
