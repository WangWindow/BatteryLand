import type { EChartsCoreOption } from "echarts/core"
import { RotateCw } from "lucide-react"
import { type FormEvent, useMemo, useState } from "react"
import { useTheme } from "@/app/theme"
import { tooltipStyle, useChartPalette, useEChart } from "@/components/battery-detail/echarts"
import { SectionHeader } from "@/components/battery-detail/panel"
import { Empty, Loading } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"
import { baseFileName, type ClassificationRow, formatCount, formatLabel } from "./model"
import {
  labelRanks,
  TRAJECTORY_GROUPS,
  type TrajectoryGroupKey,
  type TrajectoryRecord,
  trajectoryColor,
  trajectoryGroups,
  trajectoryGroupValue,
  trajectoryIssueReason,
  trajectorySeriesData,
} from "./trajectory"

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

const RANGE_OPTIONS = [
  { label: "前 500", value: 500 },
  { label: "前 2000", value: 2000 },
  { label: "全程", value: null },
] as const

type DrawnSeries = {
  cell: ClassificationRow
  group: string
  color: string
  data: (number[] | null)[]
}

/** Above this many series, per-point symbols and hover dimming cost more than they show. */
const SYMBOL_SERIES_LIMIT = 40

export function RelativeTrajectory({
  cells,
  sampledCells,
  allCells,
  trajectories,
  drawableTotal,
  capped,
  loading,
  cellsLoading,
  cellsError,
  error,
  onRetry,
}: {
  cells: ClassificationRow[]
  sampledCells: ClassificationRow[]
  allCells: ClassificationRow[]
  trajectories: Map<string, TrajectoryRecord>
  drawableTotal: number
  capped: boolean
  loading: boolean
  cellsLoading: boolean
  cellsError: unknown
  error: unknown
  onRetry: () => void
}) {
  const palette = useChartPalette()
  const { resolvedMode } = useTheme()
  const [groupBy, setGroupBy] = useState<TrajectoryGroupKey>("source")
  const [maxCycle, setMaxCycle] = useState<number | null>(null)
  const [limitInput, setLimitInput] = useState("")
  const [limitError, setLimitError] = useState("")

  const ranks = useMemo(() => labelRanks(allCells), [allCells])
  const groups = useMemo(() => trajectoryGroups(sampledCells, groupBy), [sampledCells, groupBy])
  const groupIndex = useMemo(() => new Map(groups.map((group, index) => [group, index])), [groups])

  // Parsing the sampled points depends on the range only; colour-group changes
  // reuse the parsed data instead of walking every trajectory again.
  const seriesData = useMemo(() => {
    const result = new Map<string, (number[] | null)[]>()
    for (const cell of sampledCells) {
      const item = trajectories.get(cell.battery_id)
      if (item?.status !== "ready") continue
      const data = trajectorySeriesData(item.points, maxCycle)
      if (data.length) result.set(cell.battery_id, data)
    }
    return result
  }, [sampledCells, trajectories, maxCycle])

  const drawn = useMemo<DrawnSeries[]>(() => {
    const result: DrawnSeries[] = []
    for (const cell of sampledCells) {
      const data = seriesData.get(cell.battery_id)
      if (!data) continue
      const group = trajectoryGroupValue(cell, groupBy)
      result.push({
        cell,
        group,
        color: trajectoryColor(ranks.get(cell.battery_id), groupIndex.get(group) ?? 0),
        data,
      })
    }
    return result
  }, [sampledCells, seriesData, groupBy, ranks, groupIndex])

  const issues = useMemo(() => {
    const list: string[] = []
    for (const cell of sampledCells) {
      const item = trajectories.get(cell.battery_id)
      if (!item && loading) continue
      const reason = trajectoryIssueReason(item)
      if (!reason) continue
      list.push(`${cell.source_name} / ${baseFileName(cell.file_name)}：${reason}`)
    }
    return list
  }, [sampledCells, trajectories, loading])

  const legendGroups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of drawn) counts.set(entry.group, (counts.get(entry.group) ?? 0) + 1)
    return [...counts].sort((left, right) => left[0].localeCompare(right[0], "zh-CN"))
  }, [drawn])

  const option = useMemo(() => {
    const dense = drawn.length > SYMBOL_SERIES_LIMIT
    const series = drawn.map((entry) => {
      const pointCount = entry.data.filter((point) => point != null).length
      const singlePoint = pointCount === 1
      return {
        name: `${entry.cell.source_name} / ${baseFileName(entry.cell.file_name)}`,
        type: "line",
        data: entry.data,
        showSymbol: singlePoint || !dense,
        symbol: "circle",
        symbolSize: singlePoint ? 6 : 2,
        connectNulls: false,
        sampling: "lttb",
        triggerEvent: true,
        lineStyle: {
          width: 1.2,
          color: entry.color,
          type: entry.cell.label == null ? "dashed" : "solid",
          opacity: resolvedMode === "dark" ? 0.5 : 0.38,
        },
        itemStyle: { color: entry.color },
        emphasis: {
          focus: dense ? "none" : "series",
          lineStyle: { width: 2.4, opacity: 1 },
        },
        blur: dense ? undefined : { lineStyle: { opacity: 0.05 }, itemStyle: { opacity: 0.05 } },
        z: 2,
      }
    })
    return {
      animation: false,
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
      },
      grid: { left: 60, right: 24, top: 24, bottom: 48 },
      tooltip: {
        trigger: "item",
        ...tooltipStyle(palette),
        formatter: (raw: unknown) => {
          const params = raw as { seriesIndex?: number; value?: unknown }
          const entry = params.seriesIndex != null ? drawn[params.seriesIndex] : undefined
          if (!entry) return ""
          const value = Array.isArray(params.value) ? params.value : null
          const cycle = value && typeof value[0] === "number" ? value[0] : null
          const relative = value && typeof value[1] === "number" ? value[1] : null
          const lines = [`${entry.cell.source_name} / ${baseFileName(entry.cell.file_name)}`]
          if (cycle != null && relative != null) {
            lines.push(`Cycle ${formatCount(Math.round(cycle))} · 相对容量 ${relative.toFixed(1)}%`)
          } else if (relative != null) {
            lines.push(`相对容量：${relative.toFixed(1)}%`)
          }
          if (entry.cell.cycle_max != null) {
            lines.push(`最后详细记录 Cycle ${formatCount(entry.cell.cycle_max)}`)
          }
          lines.push(
            `原有寿命标签：${formatLabel(entry.cell.label)}${entry.cell.label_beyond_detail ? "（超出详细记录）" : ""}`,
          )
          return lines.map(escapeText).join("\n")
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: maxCycle ?? undefined,
        name: "实际 Cycle 编号",
        nameLocation: "middle",
        nameGap: 30,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatCount(Math.round(value)),
        },
        axisLine: { lineStyle: { color: palette.border } },
        axisTick: { show: false },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: "相对首个有效放电容量 %",
        nameLocation: "middle",
        nameGap: 46,
        nameRotate: 90,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => value.toLocaleString("zh-CN", { maximumFractionDigits: 1 }),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.border, opacity: 0.55 } },
        scale: true,
        min: (value: { min: number; max: number }) =>
          Math.max(0, value.min - Math.max(2, (value.max - value.min) * 0.08)),
        max: (value: { min: number; max: number }) => value.max + Math.max(2, (value.max - value.min) * 0.08),
      },
      series,
    } as EChartsCoreOption
  }, [drawn, maxCycle, palette, resolvedMode])

  const host = useEChart(option)

  function setRange(value: number | null) {
    setMaxCycle(value)
    setLimitInput(value == null ? "" : String(value))
    setLimitError("")
  }

  function applyLimit(event: FormEvent) {
    event.preventDefault()
    const text = limitInput.trim()
    if (!text) {
      setMaxCycle(null)
      setLimitError("")
      return
    }
    const value = Number(text)
    if (!Number.isSafeInteger(value) || value < 1) {
      setLimitError("请输入至少为 1 的整数 Cycle 编号")
      return
    }
    setMaxCycle(value)
    setLimitError("")
  }

  const sampledCount = sampledCells.length
  let progress = ""
  if (cellsLoading) progress = "正在读取电池目录…"
  else if (!cells.length) progress = "当前筛选没有电池。"
  else if (!drawableTotal) progress = "当前筛选范围暂无可绘制曲线。"
  else if (loading && !drawn.length) {
    progress = `正在读取 ${formatCount(sampledCount)} 块电池的轨迹…`
  } else if (capped) {
    progress = `绘制 ${formatCount(drawn.length)} / ${formatCount(drawableTotal)} 块（按目录顺序等间隔抽取，缩小筛选范围可查看其余电池）`
  } else {
    progress = `绘制 ${formatCount(drawn.length)} / ${formatCount(drawableTotal)} 块电池`
  }

  const emptyMessage =
    loading && !drawn.length
      ? "正在读取电池轨迹…"
      : maxCycle != null
        ? "所选 Cycle 范围内没有容量点。"
        : "当前筛选范围暂无可绘制曲线。"

  return (
    <section className="mt-8" aria-labelledby="trajectory-title">
      <SectionHeader
        id="trajectory-title"
        title="相对容量退化轨迹"
        description="每圈最大有效放电容量除以本电池首个有效放电容量；横轴为实际 Cycle 编号。"
        actions={
          <label htmlFor="trajectory-group" className="flex items-center gap-2 text-xs text-muted-foreground">
            曲线颜色
            <NativeSelect
              id="trajectory-group"
              size="sm"
              value={groupBy}
              onChange={(event) => setGroupBy(event.target.value as TrajectoryGroupKey)}
              aria-label="曲线颜色表示"
            >
              {TRAJECTORY_GROUPS.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        }
      />
      <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-b border-border px-3 py-2">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">观察范围</span>
            <fieldset
              className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]"
              aria-label="轨迹观察范围"
            >
              <legend className="sr-only">轨迹观察范围</legend>
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={maxCycle === option.value}
                  onClick={() => setRange(option.value)}
                  className={cn(
                    "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors",
                    maxCycle === option.value
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </fieldset>
          </div>
          <div className="flex flex-col gap-1">
            <form className="flex items-end gap-1.5" onSubmit={applyLimit} noValidate>
              <label
                htmlFor="trajectory-limit"
                className="flex flex-col gap-1 text-[11px] text-muted-foreground"
              >
                显示到 Cycle
                <Input
                  id="trajectory-limit"
                  type="number"
                  min={1}
                  step={1}
                  value={limitInput}
                  onChange={(event) => {
                    setLimitInput(event.target.value)
                    setLimitError("")
                  }}
                  placeholder="全程"
                  className="w-32"
                  aria-label="显示到 Cycle"
                  aria-invalid={Boolean(limitError)}
                  aria-describedby={limitError ? "trajectory-limit-error" : undefined}
                />
              </label>
              <Button type="submit" variant="outline" size="sm">
                应用范围
              </Button>
            </form>
            {limitError && (
              <p id="trajectory-limit-error" className="text-xs text-destructive">
                {limitError}
              </p>
            )}
          </div>
        </div>

        <p
          className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          {progress}
        </p>

        {Boolean(error) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs text-destructive">
            <span>轨迹读取失败：{error instanceof Error ? error.message : "未知错误"}</span>
            <Button variant="ghost" size="xs" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </div>
        )}

        {cellsLoading ? (
          <Loading label="正在读取电池目录" />
        ) : !allCells.length ? (
          <Empty title={cellsError ? "电池目录暂不可用" : "还没有可绘制的电池"}>
            <p className="text-sm text-muted-foreground">
              {cellsError ? "请稍后刷新页面重新读取目录。" : "建立分析索引后，相对容量曲线会随分析进度出现。"}
            </p>
          </Empty>
        ) : !cells.length ? (
          <div className="flex h-[420px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
            当前筛选没有电池。
          </div>
        ) : !drawableTotal ? (
          <div className="flex h-[420px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
            当前筛选范围暂无可绘制曲线。
          </div>
        ) : loading && !drawn.length ? (
          <Loading label={`正在读取 ${formatCount(sampledCount)} 块电池的轨迹`} />
        ) : !drawn.length ? (
          <div className="flex h-[420px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
            {emptyMessage}
          </div>
        ) : (
          <div
            ref={host}
            role="img"
            aria-label={`当前筛选 ${formatCount(drawn.length)} 块电池的相对容量退化轨迹`}
            className="h-[420px] w-full sm:h-[480px]"
          />
        )}

        {drawn.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {legendGroups.map(([group, count]) => (
              <span key={group} className="inline-flex items-center gap-1.5">
                <i
                  aria-hidden="true"
                  className="inline-block h-1 w-4 rounded-full"
                  style={{ background: trajectoryColor(undefined, groupIndex.get(group) ?? 0) }}
                />
                {group} {formatCount(count)}
              </span>
            ))}
            {drawn.some((entry) => entry.cell.label == null) && <span>虚线：无寿命标签</span>}
            {drawn.some((entry) => entry.cell.label != null) && <span>颜色深浅表示同来源寿命排序</span>}
          </div>
        )}

        {issues.length > 0 && (
          <details className="border-t border-border px-3 py-2 text-xs">
            <summary className="w-fit cursor-pointer text-warning">
              {capped ? "本次抽样" : ""}未绘制 {formatCount(issues.length)} 块（展开查看）
            </summary>
            <ul className="mt-1.5 max-h-40 list-disc space-y-0.5 overflow-auto pl-5 text-muted-foreground">
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  )
}
