import { SankeyChart } from "echarts/charts"
import { TooltipComponent } from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useRef } from "react"
import type { FileQuery } from "../../contracts/http/data"
import type { Category } from "../features/data/flows"
import { count } from "../ui/format"
import { palette } from "../ui/theme"

use([CanvasRenderer, SankeyChart, TooltipComponent])

interface CompositionProps {
  rows: { path: Category[]; files: number }[]
  height: number
  dark: boolean
  onBrowse?: (options?: Partial<FileQuery>) => void
  onChoose?: (path: [number, string][]) => void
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
export default function Composition({ rows, height, dark, onBrowse, onChoose }: CompositionProps) {
  const element = useRef<HTMLDivElement>(null)
  const open = useRef({ onBrowse, onChoose })
  open.current = { onBrowse, onChoose }
  const unit = onChoose ? "块电池" : "个文件"
  useEffect(() => {
    if (!element.current) return
    const color = palette(dark)
    const chart = init(element.current)
    const labels = new Map<string, [number, string]>()
    const names = new Map<string, string>()
    const actions = new Map<string, Partial<FileQuery>>()
    const nodes: Node[] = []
    const links: Edge[] = []
    const categories = new Map<string, string>()
    const edges = new Map<string, Edge>()
    const counts = new Map<string, number>()
    for (const { path, files } of rows) {
      let previous: string | undefined
      for (const [depth, category] of path.entries()) {
        const key = JSON.stringify([depth, category.text, category.query])
        let id = categories.get(key)
        if (!id) {
          id = `n${categories.size}`
          categories.set(key, id)
          names.set(id, category.text)
          labels.set(id, [depth, category.text])
          actions.set(id, category.query)
          nodes.push({
            name: id,
            depth,
            label: depth === path.length - 1 ? { position: "left" } : undefined,
            itemStyle: {
              color: category.color
                ? color[category.color]
                : ([
                    color.accent,
                    color.success,
                    dark ? "#ba97f4" : "#805db1",
                    dark ? "#eda663" : "#bd761e",
                    color.link,
                  ][depth % 5] ?? color.accent),
            },
          })
        }
        counts.set(id, (counts.get(id) ?? 0) + files)
        if (previous) {
          const pair = `${previous}-${id}`
          const existing = edges.get(pair)
          if (existing) existing.value += files
          else {
            const link = { source: previous, target: id, value: files }
            edges.set(pair, link)
            links.push(link)
          }
        }
        previous = id
      }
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
              ? `${chartLabel(data.source)} → ${chartLabel(data.target)}  ${count(data.value)} ${unit}`
              : `${chartLabel(data.name)}  ${count(counts.get(data.name) ?? 0)} ${unit}`,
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
              width: Math.min(
                narrow ? 85 : 176,
                Math.max(44, chart.getWidth() / Math.max(4, rows[0]?.path.length ?? 0) - 24),
              ),
              overflow: "truncate",
              textBorderColor: color.surface,
              textBorderWidth: 3,
              formatter: ({ name, value }: { name: string; value: number }) => {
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
      const ids = "source" in node ? [node.source, node.target] : [node.name]
      const { onChoose, onBrowse } = open.current
      if (onChoose)
        onChoose(
          ids.flatMap((id) => {
            const entry = labels.get(id)
            return entry ? [entry] : []
          }),
        )
      else onBrowse?.(Object.assign({}, ...ids.map((id) => actions.get(id))))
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
  }, [rows, dark, unit])
  return <div className="composition" ref={element} style={{ height }} />
}
