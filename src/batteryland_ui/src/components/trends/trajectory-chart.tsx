import type { EChartsCoreOption as EChartsOption } from "echarts/core"
import { Loader2, Search } from "lucide-react"
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react"
import { axisUnit, tooltipStyle, useChartPalette, useEChart } from "@/components/battery-detail/echarts"
import { formatCount, formatValue } from "@/components/battery-detail/model"
import { SectionHeader, Segmented } from "@/components/battery-detail/panel"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import {
  type CapacityUnit,
  type ChartSeries,
  CYCLE_PRESETS,
  chartBounds,
  formatNumber,
  type SeriesPoint,
} from "./model"

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const power = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  return nice * power
}

/** Round the padded domain to even tick steps so the value axis reads cleanly. */
function niceBounds(bounds: { xMax: number; yMin: number; yMax: number }) {
  const span = bounds.yMax - bounds.yMin
  if (!(span > 0)) return { ...bounds, step: undefined }
  const step = niceStep(span / 5)
  return {
    xMax: bounds.xMax,
    yMin: Math.max(0, Number((Math.floor(bounds.yMin / step + 1e-9) * step).toFixed(10))),
    yMax: Number((Math.ceil(bounds.yMax / step - 1e-9) * step).toFixed(10)),
    step: Number(step.toFixed(10)),
  }
}

function niceXAxis(xMax: number) {
  const step = niceStep(xMax / 8)
  return { max: Math.ceil(xMax / step) * step, step }
}

function nearestValue(points: [number, number][], target: number): [number, number] | null {
  if (!points.length) return null
  let low = 0
  let high = points.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (points[middle][0] < target) low = middle + 1
    else high = middle - 1
  }
  const candidates = [points[low], points[high]].filter((point): point is [number, number] => Boolean(point))
  if (!candidates.length) return null
  return candidates.reduce((best, point) =>
    Math.abs(point[0] - target) < Math.abs(best[0] - target) ? point : best,
  )
}

function ChartMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-[300px] items-center justify-center px-6 text-center text-sm text-muted-foreground sm:h-[440px]">
      {children}
    </div>
  )
}

export function TrajectoryChart({
  unit,
  maxCycle,
  series,
  loading,
  busyLabel,
  focusId,
  emptyMessage,
  note,
  onUnitChange,
  onApplyRange,
  onFocus,
}: {
  unit: CapacityUnit
  maxCycle: number | null
  series: ChartSeries[]
  loading: boolean
  busyLabel: string | null
  focusId: string | null
  emptyMessage: string
  note?: string | null
  onUnitChange: (unit: CapacityUnit) => void
  onApplyRange: (limit: number | null) => void
  onFocus: (id: string | null) => void
}) {
  const palette = useChartPalette()
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [limitText, setLimitText] = useState(maxCycle === null ? "" : String(maxCycle))
  const [rangeError, setRangeError] = useState<string | null>(null)

  useEffect(() => {
    setLimitText(maxCycle === null ? "" : String(maxCycle))
  }, [maxCycle])

  const effectiveFocus = hoverId ?? focusId
  const bounds = useMemo(() => {
    const raw = chartBounds(
      series.map((item) => item.points),
      maxCycle,
      unit,
    )
    return raw ? niceBounds(raw) : null
  }, [series, maxCycle, unit])
  const xAxis = useMemo(() => (bounds ? niceXAxis(bounds.xMax) : null), [bounds])
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return series.filter((item) => !needle || item.name.toLocaleLowerCase().includes(needle))
  }, [series, query])
  const indexed = useMemo(
    () =>
      series.map((item) => ({
        item,
        points: item.points.filter((point): point is [number, number] => point[1] !== null),
      })),
    [series],
  )

  const option = useMemo(() => {
    const focused = Boolean(effectiveFocus)
    return {
      animation: false,
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
      },
      grid: { left: 66, right: 22, top: 18, bottom: 44 },
      tooltip: {
        trigger: "axis",
        confine: true,
        ...tooltipStyle(palette),
        axisPointer: {
          type: "line",
          lineStyle: { color: palette.muted, opacity: 0.45 },
        },
        formatter: (raw: unknown) => {
          const entries = (Array.isArray(raw) ? raw : [raw]) as {
            axisValue?: unknown
            value?: unknown
          }[]
          if (!entries.length) return ""
          const firstValue = Array.isArray(entries[0].value) ? entries[0].value : null
          const cycle = Number(entries[0].axisValue ?? firstValue?.[0])
          if (!Number.isFinite(cycle)) return ""
          const inRange = indexed.filter((entry) => {
            if (effectiveFocus && entry.item.id !== effectiveFocus) return false
            const first = entry.points[0]
            const last = entry.points.at(-1)
            return Boolean(first && last && cycle >= first[0] && cycle <= last[0])
          })
          if (!inRange.length) return ""
          const lines = [`Cycle ${formatCount(cycle)}`]
          for (const entry of inRange.slice(0, 12)) {
            const point = nearestValue(entry.points, cycle)
            if (!point) continue
            lines.push(
              `${entry.item.name}  ${formatValue(point[1], unit === "relative" ? 2 : 4)}${
                unit === "relative" ? "%" : " Ah"
              }`,
            )
          }
          if (inRange.length > 12) lines.push(`另有 ${inRange.length - 12} 条曲线未显示`)
          return lines.map(escapeText).join("<br/>")
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: xAxis?.max,
        interval: xAxis?.step,
        name: "Cycle",
        nameLocation: "middle",
        nameGap: 28,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          hideOverlap: true,
          formatter: (value: number) => formatCount(value),
        },
        axisLine: { lineStyle: { color: palette.border } },
        axisTick: { show: false },
        splitLine: { show: false },
        splitNumber: 6,
      },
      yAxis: {
        type: "value",
        min: bounds?.yMin,
        max: bounds?.yMax,
        interval: bounds?.step,
        name: axisUnit(unit),
        nameLocation: "middle",
        nameGap: 48,
        nameRotate: 90,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatNumber(value, unit === "relative" ? 1 : 3),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.border, opacity: 0.55 } },
      },
      series: series.map((item) => {
        const focusedPoint = effectiveFocus === item.id
        const active = !focused || focusedPoint
        const valid = item.points.reduce((total, point) => total + (point[1] === null ? 0 : 1), 0)
        return {
          name: item.name,
          type: "line",
          data: item.points as SeriesPoint[],
          showSymbol: valid === 1,
          symbol: "circle",
          symbolSize: 5,
          connectNulls: false,
          lineStyle: {
            width: focusedPoint ? 3 : 2,
            color: item.color,
            opacity: active ? 1 : 0.16,
          },
          itemStyle: { color: item.color, opacity: active ? 1 : 0.16 },
          emphasis: { focus: "series", lineStyle: { width: 3.2 } },
          tooltip: { show: active },
          z: focusedPoint ? 10 : 2,
        }
      }),
    } as EChartsOption
  }, [bounds, effectiveFocus, indexed, palette, series, unit, xAxis])

  const host = useEChart(option)
  const hasChart = Boolean(bounds) && series.length > 0

  function submitRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = limitText.trim()
    if (!text) {
      setRangeError(null)
      onApplyRange(null)
      return
    }
    const value = Number(text)
    if (!Number.isInteger(value) || value < 1) {
      setRangeError("请输入大于 0 的整数，或留空显示全程。")
      return
    }
    setRangeError(null)
    onApplyRange(value)
  }

  return (
    <section className="rounded-lg border border-border bg-card" aria-labelledby="trend-chart-title">
      <div className="border-b border-border px-4 py-3">
        <SectionHeader
          id="trend-chart-title"
          title="放电容量轨迹"
          description="每个点为该 cycle 记录的最大放电容量。"
        />
      </div>

      <div className="grid gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          {busyLabel && (
            <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              {busyLabel}
            </p>
          )}
          {!hasChart ? (
            loading ? (
              <ChartMessage>
                <span className="flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  正在读取电池数据…
                </span>
              </ChartMessage>
            ) : (
              <ChartMessage>{emptyMessage}</ChartMessage>
            )
          ) : (
            <div
              ref={host}
              className="h-[320px] w-full sm:h-[440px]"
              role="img"
              aria-label="多块电池放电容量随 cycle 变化的曲线"
            />
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {unit === "relative"
              ? "相对容量按每块电池首个有效放电容量归一化。"
              : "绝对容量为文件记录的放电容量 Ah；不同规格电池的数值不宜直接比较。"}
            {maxCycle !== null && ` 仅显示 Cycle ${formatNumber(maxCycle, 0)} 以内的记录。`}
            {note ? ` ${note}` : ""}
          </p>
        </div>

        <aside className="flex min-w-0 flex-col gap-4 xl:border-l xl:border-border xl:pl-4">
          <Segmented
            label="纵轴单位"
            value={unit}
            onChange={onUnitChange}
            options={[
              { value: "relative", label: "相对容量 %" },
              { value: "absolute", label: "容量 Ah" },
            ]}
          />

          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium">观察范围</p>
            <div className="flex flex-wrap gap-1">
              {CYCLE_PRESETS.map((limit) => {
                const active = maxCycle === limit
                return (
                  <Button
                    key={limit}
                    size="sm"
                    variant="outline"
                    aria-pressed={active}
                    className={cn(
                      active && "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15",
                    )}
                    onClick={() => onApplyRange(limit)}
                  >
                    前 {limit}
                  </Button>
                )
              })}
              <Button
                size="sm"
                variant="outline"
                aria-pressed={maxCycle === null}
                className={cn(
                  maxCycle === null && "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15",
                )}
                onClick={() => onApplyRange(null)}
              >
                全程
              </Button>
            </div>
          </div>

          <form className="flex flex-col gap-1.5" onSubmit={submitRange} noValidate>
            <label htmlFor="trend-max-cycle" className="text-xs font-medium">
              显示到 Cycle
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="trend-max-cycle"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="留空显示全程"
                value={limitText}
                aria-invalid={Boolean(rangeError)}
                aria-describedby={rangeError ? "trend-max-cycle-error" : undefined}
                onChange={(event) => setLimitText(event.target.value)}
              />
              <Button type="submit" variant="outline" size="sm" className="shrink-0">
                应用范围
              </Button>
            </div>
            {rangeError && (
              <p id="trend-max-cycle-error" className="text-xs text-destructive">
                {rangeError}
              </p>
            )}
          </form>

          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium">曲线图例</p>
              <span className="text-[11px] text-muted-foreground">
                显示 {formatNumber(visible.length, 0)} / {formatNumber(series.length, 0)} 条
              </span>
            </div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                className="pl-8"
                aria-label="查找曲线"
                placeholder="输入来源或电池编号"
                autoComplete="off"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={!series.length}
              />
            </div>
            <ul className="max-h-56 overflow-y-auto rounded-lg border border-border" aria-label="曲线图例">
              {visible.length ? (
                visible.map((item) => {
                  const active = focusId === item.id
                  return (
                    <li key={item.id} className="border-b border-border last:border-b-0">
                      <button
                        type="button"
                        title={item.name}
                        aria-pressed={active}
                        aria-label={`${active ? "取消突出" : "突出显示"} ${item.name} 曲线`}
                        onClick={() => onFocus(active ? null : item.id)}
                        onMouseEnter={() => setHoverId(item.id)}
                        onMouseLeave={() => setHoverId(null)}
                        className={cn(
                          "flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/60",
                          active && "bg-accent text-accent-foreground",
                        )}
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: item.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.name}</span>
                      </button>
                    </li>
                  )
                })
              ) : (
                <li className="px-2.5 py-3 text-xs text-muted-foreground">
                  {series.length ? "没有匹配的曲线。" : "绘制后显示曲线列表。"}
                </li>
              )}
            </ul>
          </div>
        </aside>
      </div>
    </section>
  )
}
