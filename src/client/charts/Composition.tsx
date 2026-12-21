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
}

const nodeGap = 16
const verticalInset = 10

/** 每列承载相同总量。最密的一列决定流带比例，稀疏列多出的空间平分到上下两端。 */
function packColumns(columns: Node[][], counts: Map<string, number>, height: number) {
  const largest = Math.max(1, ...columns.map((column) => column.length))
  const flowHeight = height - (largest - 1) * nodeGap
  return columns.flatMap((column) => {
    const total = column.reduce((sum, node) => sum + (counts.get(node.name) ?? 0), 0)
    let y = ((largest - column.length) * nodeGap) / 2
    return column.map((node) => {
      const localY = y / height
      y += nodeGap + (flowHeight * (counts.get(node.name) ?? 0)) / Math.max(1, total)
      return { ...node, localY }
    })
  })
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
    const levels: Node[][] = []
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
          levels[depth] ??= []
          levels[depth].push({
            name: id,
            depth,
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

    const packed = packColumns(levels, counts, height - 2 * verticalInset)
    const chartLabel = (id: string) => names.get(id) ?? ""
    function draw() {
      const columns = Math.max(1, rows[0]?.path.length ?? 0)
      const column = Math.floor((chart.getWidth() - 8) / columns)
      const narrow = column < 124
      const nodeWidth = narrow ? 7 : 12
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
            data: packed,
            links,
            top: verticalInset,
            bottom: verticalInset,
            left: 8,
            // Match the column headers and leave the last label its own space.
            right: Math.max(0, column - nodeWidth),
            nodeGap,
            nodeWidth,
            draggable: false,
            // Keep the edge stacking order consistent with the packed node order.
            layoutIterations: 0,
            label: {
              color: color.text,
              fontSize: 12,
              width: Math.max(44, column - nodeWidth - 12),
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
  }, [rows, height, dark, unit])
  return <div className="composition" ref={element} style={{ height, minWidth: (rows[0]?.path.length ?? 0) * 112 }} />
}
