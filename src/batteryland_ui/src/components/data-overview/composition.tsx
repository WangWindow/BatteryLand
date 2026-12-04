import { SankeyChart } from "echarts/charts"
import type { ECElementEvent, EChartsCoreOption } from "echarts/core"
import { use } from "echarts/core"
import { ArrowLeft, ArrowRight, Filter, Plus, X } from "lucide-react"
import { useMemo, useState } from "react"
import { useTheme } from "@/app/theme"
import { interpolateHex, tooltipStyle, useChartPalette, useEChart } from "@/components/battery-detail/echarts"
import { SectionHeader } from "@/components/battery-detail/panel"
import { Empty, Loading } from "@/components/common"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"
import { FilterChips } from "./filter-chips"
import {
  buildSankey,
  type ClassificationRow,
  DIMENSION_LABELS,
  type FilterChip,
  type Filters,
  FLOW_DIMENSIONS,
  FLOW_PRESETS,
  type FlowDimensionKey,
  formatCount,
  hasFilters,
  type SankeyLink,
  type SankeyNode,
} from "./model"

use([SankeyChart])

const CHEMISTRY_COLORS: Record<string, string> = {
  "NMC / NCM": "primary",
  LFP: "green",
  NCA: "purple",
  LCO: "comparison",
  "LCO + NMC 混合": "pink",
  "NMC + NCA 混合": "pink",
  未知: "muted",
  未分类: "muted",
}

function sameAxes(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function AxisCard({
  index,
  total,
  dimension,
  axes,
  onChange,
  onMove,
  onRemove,
}: {
  index: number
  total: number
  dimension: string
  axes: string[]
  onChange: (key: string) => void
  onMove: (direction: -1 | 1) => void
  onRemove: () => void
}) {
  const label = DIMENSION_LABELS.get(dimension as FlowDimensionKey) ?? dimension
  return (
    <div className="flex w-[188px] shrink-0 flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] text-muted-foreground">第 {index + 1} 轴</span>
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={index === 0}
            onClick={() => onMove(-1)}
            aria-label={`左移${label}`}
            title={`左移${label}`}
          >
            <ArrowLeft aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={index >= total - 1}
            onClick={() => onMove(1)}
            aria-label={`右移${label}`}
            title={`右移${label}`}
          >
            <ArrowRight aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={axes.length <= 3}
            onClick={onRemove}
            aria-label={`移除${label}`}
            title={axes.length <= 3 ? "至少保留三个维度" : `移除${label}`}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
      <NativeSelect
        size="sm"
        value={dimension}
        onChange={(event) => onChange(event.target.value)}
        className="w-full"
        aria-label={`第 ${index + 1} 轴维度`}
      >
        {FLOW_DIMENSIONS.map((option) => (
          <option
            key={option.key}
            value={option.key}
            disabled={option.key !== dimension && axes.includes(option.key)}
          >
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}

export function DataComposition({
  allCells,
  cells,
  filters,
  loading,
  error,
  canUndo,
  canClear,
  onApplyValues,
  onRemoveFilter,
  onOpenFilters,
  onUndo,
  onClear,
}: {
  allCells: ClassificationRow[]
  cells: ClassificationRow[]
  filters: Filters
  loading: boolean
  error: unknown
  canUndo: boolean
  canClear: boolean
  onApplyValues: (entries: [FlowDimensionKey, string][]) => void
  onRemoveFilter: (id: FilterChip["id"]) => void
  onOpenFilters: () => void
  onUndo: () => void
  onClear: () => void
}) {
  const palette = useChartPalette()
  const { resolvedMode } = useTheme()
  const [axes, setAxes] = useState<string[]>([...FLOW_PRESETS.material])
  const dimensions = axes as FlowDimensionKey[]
  const graph = useMemo(() => buildSankey(cells, dimensions), [cells, dimensions])
  const preset = sameAxes(axes, FLOW_PRESETS.material)
    ? "material"
    : sameAxes(axes, FLOW_PRESETS.condition)
      ? "condition"
      : null
  const height = Math.max(
    380,
    Math.min(760, Math.max(...graph.groups.map((group) => group.values.length), 1) * 26 + 120),
  )

  const option = useMemo(() => {
    const nodeByName = new Map(graph.nodes.map((node) => [node.name, node]))
    const chemistryColor = (name: string) => {
      const token = CHEMISTRY_COLORS[name]
      if (token === "primary") return palette.primary
      if (token === "green") return palette.green
      if (token === "purple") return palette.purple
      if (token === "comparison") return palette.comparison
      if (token === "pink") return palette.pink
      return palette.muted
    }
    const soft = interpolateHex(palette.surface, palette.primary, 0.45)
    const edgeColor = (link: SankeyLink) => {
      const leftNode = nodeByName.get(link.source)
      const rightNode = nodeByName.get(link.target)
      if (leftNode?.dimension === "cathode") return chemistryColor(leftNode.displayName)
      if (rightNode?.dimension === "cathode") return chemistryColor(rightNode.displayName)
      return palette.primary
    }
    const nodeData = graph.nodes.map((node) => ({
      ...node,
      itemStyle: {
        color:
          node.dimension === "cathode"
            ? chemistryColor(node.displayName)
            : node.depth === 0
              ? palette.primary
              : soft,
        borderColor: palette.surface,
        borderWidth: 1,
      },
      label: { position: node.depth === 0 || node.depth === graph.groups.length - 1 ? "left" : "right" },
    }))
    const linkData = graph.links.map((link) => ({
      ...link,
      lineStyle: {
        color: edgeColor(link),
        opacity: resolvedMode === "dark" ? 0.5 : 0.3,
        curveness: 0.5,
      },
      emphasis: { lineStyle: { opacity: 0.9 } },
    }))
    return {
      animation: false,
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
        fontSize: 12,
      },
      tooltip: {
        trigger: "item",
        ...tooltipStyle(palette),
        formatter: (raw: unknown) => {
          const params = raw as { dataType?: string; data?: SankeyNode | SankeyLink }
          const data = params.data
          if (!data) return ""
          if ("left" in data && "right" in data) {
            return escapeText(
              `${DIMENSION_LABELS.get(data.left.dimension)} ${data.left.value} → ${DIMENSION_LABELS.get(data.right.dimension)} ${data.right.value}：${formatCount(data.value)} 块电池`,
            )
          }
          return escapeText(
            `${DIMENSION_LABELS.get(data.dimension)} ${data.displayName}：${formatCount(data.value)} 块电池`,
          )
        },
      },
      series: [
        {
          type: "sankey",
          data: nodeData,
          links: linkData,
          left: 100,
          right: 80,
          top: 18,
          bottom: 18,
          nodeWidth: 12,
          nodeGap: 9,
          nodeAlign: "justify",
          layoutIterations: 0,
          draggable: false,
          emphasis: { focus: "adjacency" },
          lineStyle: { opacity: resolvedMode === "dark" ? 0.5 : 0.3 },
          label: {
            show: true,
            color: palette.foreground,
            fontSize: 12,
            backgroundColor: palette.surface,
            padding: [2, 4],
            borderRadius: 3,
            formatter: (params: { data?: { displayName?: string }; name?: string }) =>
              params.data?.displayName ?? params.name ?? "",
          },
        },
      ],
    } as EChartsCoreOption
  }, [graph, palette, resolvedMode])

  const onClick = (params: ECElementEvent) => {
    const raw = params as unknown as { dataType?: string; data?: SankeyNode | SankeyLink }
    if (!raw.data) return
    if (raw.dataType === "edge" && "left" in raw.data && "right" in raw.data) {
      onApplyValues([
        [raw.data.left.dimension, raw.data.left.value],
        [raw.data.right.dimension, raw.data.right.value],
      ])
      return
    }
    if ("dimension" in raw.data) {
      onApplyValues([[raw.data.dimension, raw.data.displayName]])
    }
  }
  const host = useEChart(option, onClick)

  function changeAxis(index: number, key: string) {
    if (axes.includes(key) && key !== axes[index]) return
    setAxes(axes.map((axis, position) => (position === index ? key : axis)))
  }

  function moveAxis(index: number, direction: -1 | 1) {
    const target = index + direction
    if (target < 0 || target >= axes.length) return
    const next = [...axes]
    ;[next[index], next[target]] = [next[target], next[index]]
    setAxes(next)
  }

  return (
    <section className="mt-8" aria-labelledby="composition-title">
      <SectionHeader
        id="composition-title"
        title="数据组成"
        description="按所选维度统计已去重电池的构成；点击节点或连线即可加入筛选。"
        actions={
          <fieldset
            className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]"
            aria-label="桑基图快捷视图"
          >
            <legend className="sr-only">桑基图快捷视图</legend>
            {[
              { key: "material", label: "材料与形态", axes: FLOW_PRESETS.material },
              { key: "condition", label: "测试工况", axes: FLOW_PRESETS.condition },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={preset === item.key}
                onClick={() => setAxes([...item.axes])}
                className={cn(
                  "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors",
                  preset === item.key
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </fieldset>
        }
      />
      <div className="mt-3 rounded-lg border border-border bg-card p-3">
        <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
          {axes.map((key, index) => (
            <AxisCard
              key={key}
              index={index}
              total={axes.length}
              dimension={key}
              axes={axes}
              onChange={(next) => changeAxis(index, next)}
              onMove={(direction) => moveAxis(index, direction)}
              onRemove={() => setAxes(axes.filter((_, position) => position !== index))}
            />
          ))}
          {axes.length < FLOW_DIMENSIONS.length && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const next = FLOW_DIMENSIONS.find((dimension) => !axes.includes(dimension.key))
                if (next) setAxes([...axes, next.key])
              }}
              className="h-auto min-h-[70px] w-[112px] shrink-0 flex-col gap-1 border-dashed text-xs"
            >
              <Plus aria-hidden="true" />
              添加维度
            </Button>
          )}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
          <span className="text-xs text-muted-foreground">
            {hasFilters(filters)
              ? `筛选中：${formatCount(cells.length)} / ${formatCount(allCells.length)} 块电池`
              : `全部 ${formatCount(allCells.length)} 块电池`}
          </span>
          <FilterChips filters={filters} onRemove={(id) => onRemoveFilter(id)} />
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <Button variant="outline" size="sm" onClick={onOpenFilters}>
              <Filter aria-hidden="true" />
              筛选电池
            </Button>
            <Button variant="ghost" size="sm" disabled={!canUndo} onClick={onUndo}>
              撤销
            </Button>
            <Button variant="ghost" size="sm" disabled={!canClear} onClick={onClear}>
              清空
            </Button>
          </div>
        </div>

        <div className="mt-2 overflow-x-auto rounded-lg border border-border bg-muted/20">
          {loading ? (
            <Loading label="正在读取电池目录" />
          ) : error && !allCells.length ? (
            <div className="flex h-[240px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
              电池目录暂不可用。
            </div>
          ) : !allCells.length ? (
            <Empty title="还没有已分析的电池">
              <p className="text-sm text-muted-foreground">
                在上方建立分析索引后，数据组成会随分析进度出现。
              </p>
            </Empty>
          ) : !cells.length ? (
            <Empty title="没有符合筛选条件的电池">
              <Button variant="outline" size="sm" onClick={onClear}>
                清空筛选
              </Button>
            </Empty>
          ) : (
            <div
              ref={host}
              role="img"
              aria-label={`${dimensions.map((key) => DIMENSION_LABELS.get(key)).join("、")}的电池组成桑基图，共 ${formatCount(cells.length)} 块电池`}
              className="w-full"
              style={{ height, minWidth: Math.max(640, dimensions.length * 150) }}
            />
          )}
        </div>

        <p className="mt-2 text-xs text-muted-foreground">
          同内容文件只计一次；点击图表中的节点或连线也可筛选。
          <span className="lg:hidden"> 窄屏下可左右滚动图表与维度条。</span>
        </p>
      </div>
    </section>
  )
}
