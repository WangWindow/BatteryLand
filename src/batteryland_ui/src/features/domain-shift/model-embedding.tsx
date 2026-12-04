import type { ECharts, EChartsOption } from "echarts"
import { ScatterChart } from "echarts/charts"
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  ToolboxComponent,
  TooltipComponent,
} from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { ChevronDown } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { DomainShiftAnalysis, DomainShiftModelAnalysis } from "../../api/types"
import { useTheme } from "../../app/theme"
import { Button } from "../../components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/ui/collapsible"
import { Field, FieldLabel } from "../../components/ui/field"
import { Input } from "../../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table"

use([
  ScatterChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  DataZoomComponent,
  ToolboxComponent,
  CanvasRenderer,
])

const palette = [
  "#0072b2",
  "#d55e00",
  "#cc79a7",
  "#332288",
  "#e69f00",
  "#009e73",
  "#56b4e9",
  "#b59b00",
  "#d62728",
  "#9467bd",
]
const targetColors: Record<string, string> = {
  CALCE: "#0072b2",
  HNEI: "#d55e00",
  MATR: "#cc79a7",
  SNL: "#332288",
  MICH_EXP: "#e69f00",
  MICH: "#009e73",
  RWTH: "#56b4e9",
  HUST: "#b59b00",
  Tongji: "#333333",
  XJTU: "#d62728",
  SDU: "#9467bd",
}
const cross = "path://M-6,-1 L-1,-1 L-1,-6 L1,-6 L1,-1 L6,-1 L6,1 L1,1 L1,6 L-1,6 L-1,1 L-6,1 Z"
const display = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? "—" : value.toFixed(4)

export function embeddingChartOptions(
  analysis: DomainShiftModelAnalysis,
  dark: boolean,
  tokens: { text?: string; border?: string; background?: string; muted?: string } = {},
): EChartsOption {
  const source = analysis.points.filter((point) => point.domain === "源域")
  const targets = new Map<string, typeof analysis.points>()
  for (const point of analysis.points.filter((point) => point.domain !== "源域")) {
    const group = targets.get(point.dataset) ?? []
    group.push(point)
    targets.set(point.dataset, group)
  }
  const text = tokens.text || (dark ? "#c9d1d9" : "#59636e")
  const border = tokens.border || (dark ? "#3d444d" : "#d8dee4")
  const background = tokens.background || (dark ? "#0d1117" : "#ffffff")
  const muted = tokens.muted || (dark ? "#9198a1" : "#59636e")
  const method = analysis.method === "tsne" ? "t-SNE" : "PCA"
  const data = (points: typeof analysis.points) =>
    points.map((point) => ({ ...point, value: [point.x, point.y] }))
  return {
    animation: false,
    backgroundColor: background,
    textStyle: { color: text },
    aria: { enabled: true, description: "源域灰色十字、目标域彩色圆点，全部数据联合降维。" },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (raw) => {
        const item = Array.isArray(raw) ? raw[0] : raw
        const point = item.data as DomainShiftModelAnalysis["points"][number]
        return `${point.dataset_name} · ${point.domain}\n电池：${point.cell_uid}${point.cycle_number == null ? "" : `\n窗口结束循环：${point.cycle_number}`}\n${method} 1：${display(point.x)}\n${method} 2：${display(point.y)}`
      },
    },
    legend: { type: "scroll", top: 8, textStyle: { color: text } },
    toolbox: {
      top: 38,
      right: 8,
      feature: {
        restore: { title: "重置视图" },
        saveAsImage: { title: "下载 PNG", name: `battery-domain-${analysis.method}`, pixelRatio: 3 },
      },
    },
    grid: { left: 64, right: 30, top: 80, bottom: 80 },
    xAxis: {
      type: "value",
      name: `${method} dimension 1`,
      nameLocation: "middle",
      nameGap: 38,
      axisLine: { lineStyle: { color: border } },
      splitLine: { lineStyle: { color: border, opacity: 0.4 } },
    },
    yAxis: {
      type: "value",
      name: `${method} dimension 2`,
      nameLocation: "middle",
      nameGap: 48,
      axisLine: { lineStyle: { color: border } },
      splitLine: { lineStyle: { color: border, opacity: 0.4 } },
    },
    dataZoom: [
      { type: "inside", xAxisIndex: 0 },
      { type: "inside", yAxisIndex: 0 },
      { type: "slider", xAxisIndex: 0, bottom: 8, height: 18 },
    ],
    series: [
      {
        id: "source",
        name: `源域（${source.length}）`,
        type: "scatter",
        symbol: cross,
        symbolSize: 12,
        itemStyle: { color: muted, opacity: 0.55 },
        data: data(source),
        z: 2,
      },
      ...[...targets].map(([id, points], index) => ({
        id,
        name: `${points[0].dataset_name}（${points.length}）`,
        type: "scatter" as const,
        symbol: "circle",
        symbolSize: 10,
        itemStyle: {
          color: targetColors[points[0].dataset_name] ?? palette[index % palette.length],
          opacity: 0.7,
          borderColor: background,
          borderWidth: 0.7,
        },
        data: data(points),
        z: 3,
      })),
    ],
  }
}

export function ModelEmbeddingChart({ analysis }: { analysis: DomainShiftModelAnalysis }) {
  const host = useRef<HTMLDivElement>(null)
  const instance = useRef<ECharts | null>(null)
  const { resolvedMode } = useTheme()
  useEffect(() => {
    if (!host.current) return
    const chart = init(host.current, undefined, { renderer: "canvas" })
    instance.current = chart
    const styles = getComputedStyle(host.current)
    const token = (name: string) => styles.getPropertyValue(name).trim()
    chart.setOption(
      embeddingChartOptions(analysis, resolvedMode === "dark", {
        text: token("--muted-foreground"),
        border: token("--border"),
        background: token("--background"),
        muted: token("--muted-foreground"),
      }),
    )
    const resize = () => chart.resize()
    window.addEventListener("resize", resize)
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize)
    observer?.observe(host.current)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", resize)
      chart.dispose()
      instance.current = null
    }
  }, [analysis, resolvedMode])
  return (
    <div
      ref={host}
      className="h-[530px] w-full max-md:h-[410px]"
      role="img"
      aria-label="源域与目标域模型 embedding 联合降维图"
    />
  )
}

export function ModelEmbeddingResults({ result }: { result: DomainShiftAnalysis }) {
  const analysis = result.model_analysis
  const [target, setTarget] = useState("")
  const [search, setSearch] = useState("")
  const matches = useMemo(
    () =>
      analysis?.matches.filter(
        (row) =>
          (!target || row.target_id === target) &&
          (!search || row.cell_uid.toLowerCase().includes(search.toLowerCase())),
      ) ?? [],
    [analysis, target, search],
  )
  if (!analysis)
    return <p className="text-sm text-muted-foreground">模型特征分析结果尚不可用，请重新开始分析。</p>
  const method = analysis.method === "tsne" ? "t-SNE" : "PCA"
  const representation = result.representation
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <section className="flex flex-col gap-2">
        <span className="text-xs font-medium text-primary">模型表示分析</span>
        <h2 className="text-xl font-semibold">源域与目标域的特征空间</h2>
        <p className="text-sm break-words text-muted-foreground">
          {representation?.model_type} ·{" "}
          {representation?.weight_source === "random"
            ? `随机初始化（种子 ${representation.initialization_seed}）`
            : representation?.checkpoint_name}{" "}
          · embedding
        </p>
        <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-3">
          <MiniMetric
            label="输入 / 池化维度"
            value={`${analysis.input_dimensions} / ${analysis.pooled_dimensions}`}
          />
          <MiniMetric
            label={`分析样本（${result.summary.sample_unit}）`}
            value={result.summary.sample_count.toLocaleString()}
          />
          <MiniMetric
            label="源域 / 目标域数据集"
            value={`${result.summary.source_count} / ${result.summary.target_count}`}
          />
        </div>
      </section>
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{method} 联合降维图</h3>
          <span className="text-xs text-muted-foreground">
            {analysis.points.length.toLocaleString()} 个点
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          源域为灰色十字，目标域按数据集着色。悬停查看电池，点击图例筛选，滚轮缩放，可下载 PNG。
        </p>
        <ModelEmbeddingChart analysis={analysis} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          {result.summary.sample_unit === "电池"
            ? "每个点代表一块电池的窗口 embedding 均值。"
            : "每个点代表一个早期循环窗口。"}
          全部源域和目标域联合拟合；二维图用于观察局部分布，相近程度结合下方原始表示的距离判断。
        </p>
        <p className="text-xs text-muted-foreground">
          {analysis.method === "tsne"
            ? `PCA 预降维：${analysis.pca_dimensions} 维 · 实际 perplexity：${analysis.perplexity == null ? "—" : analysis.perplexity.toFixed(1)}`
            : `PC1 / PC2 解释方差：${((analysis.explained_variance[0] ?? 0) * 100).toFixed(1)}% / ${((analysis.explained_variance[1] ?? 0) * 100).toFixed(1)}%`}
        </p>
      </section>
      {analysis.warnings.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 rounded-lg border border-warning/30 bg-warning/10 py-2.5 pr-4 pl-8 text-xs text-warning">
          {analysis.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">目标域与源域的接近程度</h3>
        <p className="text-xs text-muted-foreground">
          距离使用池化 embedding 的余弦距离，越小表示方向越接近。
        </p>
        <div className="overflow-hidden rounded-lg border border-border">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {["目标域", "电池数", "中心余弦距离", "最近源域电池平均距离"].map((label) => (
                  <TableHead key={label} className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {analysis.similarities.map((row) => (
                <TableRow key={row.target_id}>
                  <TableCell className="px-3 py-2">{row.target_name}</TableCell>
                  <TableCell className="px-3 py-2 text-right tabular-nums">{row.samples}</TableCell>
                  <TableCell className="px-3 py-2 text-right tabular-nums">
                    {display(row.centroid_cosine_distance)}
                  </TableCell>
                  <TableCell className="px-3 py-2 text-right tabular-nums">
                    {display(row.mean_nearest_source_distance)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">目标电池的源域最近邻</h3>
        <div className="flex flex-wrap items-end gap-3">
          <Field className="w-full sm:w-56">
            <FieldLabel htmlFor="ds-match-target">目标域</FieldLabel>
            <NativeSelect
              id="ds-match-target"
              aria-label="匹配表目标域"
              className="w-full"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            >
              <NativeSelectOption value="">全部目标域</NativeSelectOption>
              {analysis.similarities.map((row) => (
                <NativeSelectOption key={row.target_id} value={row.target_id}>
                  {row.target_name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field className="w-full sm:w-64">
            <FieldLabel htmlFor="ds-match-search">查找电池</FieldLabel>
            <Input
              id="ds-match-search"
              aria-label="查找目标电池"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="电池编号或文件名"
            />
          </Field>
          <Button
            type="button"
            variant="outline"
            disabled={!target && !search}
            onClick={() => {
              setTarget("")
              setSearch("")
            }}
          >
            清空筛选
          </Button>
        </div>
        <div className="max-h-[470px] overflow-auto rounded-lg border border-border">
          <Table className="min-w-[720px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {["目标域", "目标电池", "最近源域", "源域电池", "余弦距离"].map((label) => (
                  <TableHead key={label} className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {matches.slice(0, 2000).map((row) => (
                <TableRow key={`${row.target_id}:${row.cell_uid}`}>
                  <TableCell className="px-3 py-2">{row.target_name}</TableCell>
                  <TableCell className="px-3 py-2 font-mono text-xs break-words">{row.cell_uid}</TableCell>
                  <TableCell className="px-3 py-2">{row.nearest_source_name || "—"}</TableCell>
                  <TableCell className="px-3 py-2 font-mono text-xs break-words">
                    {row.nearest_source_cell_uid || "—"}
                  </TableCell>
                  <TableCell className="px-3 py-2 text-right tabular-nums">
                    {display(row.cosine_distance)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {matches.length === 0 && (
          <p className="text-sm text-muted-foreground">没有符合筛选条件的目标电池。</p>
        )}
        {matches.length > 2000 && (
          <p className="text-xs text-muted-foreground">
            当前匹配 {matches.length} 块电池，显示前 2000 条；可按目标域或电池编号筛选。
          </p>
        )}
      </section>
      <Collapsible>
        <CollapsibleTrigger className="group inline-flex items-center gap-1 text-sm font-medium hover:text-primary">
          <ChevronDown
            className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            aria-hidden="true"
          />
          模型分析数据概览
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[560px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {["数据集", "域", "电池数", "提取窗口", "分析样本"].map((label) => (
                    <TableHead key={label} className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.datasets.map((row) => (
                  <TableRow key={row.source_id}>
                    <TableCell className="px-3 py-2">{row.name}</TableCell>
                    <TableCell className="px-3 py-2">{row.domain}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.cells}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {row.extracted_cycles}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.samples}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3.5 py-2.5">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-0.5 block text-base font-semibold tabular-nums">{value}</strong>
    </div>
  )
}
