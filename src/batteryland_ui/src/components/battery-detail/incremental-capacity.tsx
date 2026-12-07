import { useQuery } from "@tanstack/react-query"
import type { EChartsCoreOption as EChartsOption } from "echarts/core"
import { Maximize2, RotateCw } from "lucide-react"
import { useMemo } from "react"
import { api, type IncrementalCapacity } from "@/api/client"
import { Section } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { formatCount } from "@/lib/format"
import { qk } from "@/lib/query-keys"
import { useInView } from "@/lib/use-in-view"
import { tooltipStyle, useChartPalette, useZoomableEChart } from "./echarts"
import { formatValue, incrementalPoints } from "./model"
import { PendingBlock, Segmented } from "./panel"

type Phase = "charge" | "discharge"

function useIncrementalCapacity(batteryId: string, index: number | null, enabled: boolean) {
  return useQuery({
    queryKey: qk.batteryIncremental(batteryId, index),
    enabled: enabled && index != null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async ({ signal }) => {
      const result = await api.batteryIncrementalCapacity(batteryId, index as number, signal)
      return result
    },
    refetchInterval: (query) =>
      query.state.status === "error" ? false : query.state.data?.kind === "pending" ? 1500 : false,
  })
}

function phaseLabel(phase: Phase): string {
  return phase === "charge" ? "充电" : "放电"
}

function statusLine(
  role: "当前" | "对照",
  number: number | null,
  data: IncrementalCapacity | null,
  phase: Phase,
): string {
  if (number == null) return ""
  if (!data) return `${role} Cycle ${formatCount(number)}：正在计算…`
  const curve = data[phase]
  if (curve.status === "ready") {
    const range =
      curve.voltage_range_V == null
        ? ""
        : `，电压 ${formatValue(curve.voltage_range_V[0], 3)}–${formatValue(curve.voltage_range_V[1], 3)} V`
    return `${role} Cycle ${formatCount(number)} · ${phaseLabel(phase)}：${formatCount(curve.sample_count)} 个采样点${range}，${formatCount(curve.derivative_bins)} 个连续差分区间。`
  }
  return `${role} Cycle ${formatCount(number)} · ${phaseLabel(phase)}不可计算：${curve.reason ?? "数据不足"}。`
}

function DerivativeChart({
  current,
  reference,
  phase,
}: {
  current: IncrementalCapacity
  reference: IncrementalCapacity | null
  phase: Phase
}) {
  const palette = useChartPalette()
  const currentPoints = incrementalPoints(current[phase])
  const referencePoints = incrementalPoints(reference?.[phase])
  const option = useMemo(() => {
    const series = [
      {
        name: `当前 Cycle ${current.number}`,
        type: "line",
        data: currentPoints,
        showSymbol: false,
        sampling: currentPoints.length > 2000 ? "lttb" : undefined,
        lineStyle: { color: palette.primary, width: 2 },
        itemStyle: { color: palette.primary },
        emphasis: { focus: "none" },
      },
      ...(reference
        ? [
            {
              name: `对照 Cycle ${reference.number}`,
              type: "line",
              data: referencePoints,
              showSymbol: false,
              sampling: referencePoints.length > 2000 ? "lttb" : undefined,
              lineStyle: { color: palette.comparison, width: 1.8, type: "dashed" },
              itemStyle: { color: palette.comparison },
              emphasis: { focus: "none" },
            },
          ]
        : []),
    ]
    return {
      animation: false,
      textStyle: {
        fontFamily: "Geist Variable, Noto Sans CJK SC, sans-serif",
        color: palette.muted,
      },
      grid: { left: 58, right: 18, top: 16, bottom: 38 },
      tooltip: {
        trigger: "axis",
        ...tooltipStyle(palette),
        axisPointer: { type: "line", lineStyle: { color: palette.muted, opacity: 0.45 } },
        formatter: (raw: unknown) => {
          const params = (Array.isArray(raw) ? raw : [raw]) as {
            value?: unknown
            seriesName?: string
          }[]
          const point = Array.isArray(params[0]?.value) ? (params[0].value as number[]) : null
          if (!point) return ""
          const lines = [`电压 ${formatValue(point[0], 3)} V`]
          for (const entry of params) {
            const value = Array.isArray(entry.value) ? entry.value[1] : null
            if (typeof value !== "number" || !Number.isFinite(value)) continue
            lines.push(`${entry.seriesName ?? ""}  ${formatValue(value, 4)} Ah/V`)
          }
          return lines.join("\n")
        },
      },
      xAxis: {
        type: "value",
        name: "电压 / V",
        nameLocation: "middle",
        nameGap: 26,
        scale: true,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatValue(value, 2),
        },
        axisLine: { lineStyle: { color: palette.border } },
        axisTick: { show: false },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: "dQ/dV (Ah/V)",
        nameLocation: "middle",
        nameGap: 46,
        nameRotate: 90,
        nameTextStyle: { color: palette.muted, fontSize: 11 },
        min: 0,
        axisLabel: {
          color: palette.muted,
          fontSize: 11,
          formatter: (value: number) => formatValue(value, 3),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.border, opacity: 0.5 } },
      },
      series,
    } as EChartsOption
  }, [current.number, currentPoints, palette, reference, referencePoints])
  const chart = useZoomableEChart(option, {
    resetKey: `${current.number}|${reference?.number ?? "none"}|${phase}`,
  })
  return (
    <div className="relative">
      <div
        ref={chart.host}
        className="h-[300px] w-full rounded-md focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        role="img"
        aria-label="增量容量曲线；滚轮或加减号缩放，拖动或方向键平移，双击或按 0 恢复全程"
      />
      {chart.zoomed && (
        <Button
          variant="outline"
          size="xs"
          className="absolute top-2 right-2"
          onClick={chart.reset}
          title="双击图表或按 0 也可以恢复全程"
          aria-label="恢复增量容量曲线全程"
        >
          <Maximize2 aria-hidden="true" />
          恢复全程
        </Button>
      )}
    </div>
  )
}

export function IncrementalCapacityPanel({
  batteryId,
  active,
  currentIndex,
  referenceIndex,
  currentNumber,
  referenceNumber,
  phase,
  onPhaseChange,
  pending = false,
  error,
  onRetry,
}: {
  batteryId: string
  active: boolean
  currentIndex: number | null
  referenceIndex: number | null
  currentNumber: number | null
  referenceNumber: number | null
  phase: Phase
  onPhaseChange: (phase: Phase) => void
  pending?: boolean
  error?: unknown
  onRetry: () => void
}) {
  const [sectionRef, inView] = useInView<HTMLElement>("0px", true, active ? "single" : "multi")
  const current = useIncrementalCapacity(batteryId, currentIndex, active && inView)
  const reference = useIncrementalCapacity(batteryId, referenceIndex, active && inView)
  const currentData = current.data?.kind === "ready" ? current.data.data : null
  const referenceData = reference.data?.kind === "ready" ? reference.data.data : null
  const currentPending = current.isPending || current.data?.kind === "pending"
  const referencePending = reference.isPending || reference.data?.kind === "pending"
  const formula = phase === "charge" ? "充电 dQ/dV（Ah/V）" : "放电 −dQ/dV（Ah/V，显示正值）"
  const currentSeries = incrementalPoints(currentData?.[phase])
  const referenceSeries = incrementalPoints(referenceData?.[phase])
  const hasCurve = currentSeries.length > 0 || referenceSeries.length > 0

  return (
    <div ref={sectionRef}>
      <Section
        id="incremental-capacity-title"
        title="增量容量 dQ/dV"
        description="从完整采样记录中选取单一近恒流段，5 mV 分箱、相邻五箱平滑；仅用于观察。"
        actions={
          <Segmented
            label="增量容量阶段"
            value={phase}
            onChange={onPhaseChange}
            options={[
              { value: "charge", label: "充电" },
              { value: "discharge", label: "放电" },
            ]}
          />
        }
      >
        <div className="rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 rounded bg-chart-1" aria-hidden="true" />
                当前 Cycle {currentNumber ?? "—"} · 实线
              </span>
              {referenceIndex != null && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 border-t border-dashed border-chart-4" aria-hidden="true" />
                  对照 Cycle {referenceNumber ?? "—"} · 虚线
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{formula}</p>
          </div>
          {pending ? (
            <PendingBlock label="电池文件读取完成后计算 dQ/dV…" className="h-[220px]" />
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <p className="text-sm text-destructive">
                {error instanceof Error ? error.message : "电池文件读取失败。"}
              </p>
              <Button variant="outline" size="sm" onClick={onRetry}>
                <RotateCw aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : !active || currentIndex == null ? (
            <div className="flex h-[180px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
              切换到单圈查看并选择 Cycle 后计算 dQ/dV。
            </div>
          ) : current.error ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <p className="text-sm text-destructive">
                {current.error instanceof Error ? current.error.message : "增量容量读取失败。"}
              </p>
              <Button variant="outline" size="sm" onClick={() => void current.refetch()}>
                <RotateCw aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : currentPending && !currentData ? (
            <PendingBlock
              label={`正在计算 Cycle ${formatCount(currentNumber)} 的 dQ/dV…`}
              className="h-[220px]"
            />
          ) : !currentData ? (
            <div className="flex h-[180px] items-center justify-center text-sm text-muted-foreground">
              暂无增量容量数据。
            </div>
          ) : (
            <>
              {hasCurve ? (
                <DerivativeChart current={currentData} reference={referenceData} phase={phase} />
              ) : (
                <div className="flex h-[220px] items-center justify-center px-6 text-center text-sm text-muted-foreground">
                  {currentData[phase].reason ?? "该阶段无法计算 dQ/dV。"}
                </div>
              )}
              <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                <p>{statusLine("当前", currentNumber, currentData, phase)}</p>
                {referenceIndex != null && (
                  <p>
                    {referencePending && !referenceData
                      ? `对照 Cycle ${formatCount(referenceNumber)}：正在计算…`
                      : statusLine("对照", referenceNumber, referenceData, phase)}
                  </p>
                )}
                {reference.error && (
                  <p className="text-destructive">
                    对照 Cycle 读取失败：
                    {reference.error instanceof Error ? reference.error.message : "未知错误"}
                  </p>
                )}
                <p className="mt-1">曲线支持滚轮缩放横轴、拖动平移、双击恢复全程。</p>
              </div>
            </>
          )}
        </div>
      </Section>
    </div>
  )
}
