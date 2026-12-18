import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Popover, Segmented, Select, Spin } from "antd"
import { CircleHelp, Download } from "lucide-react"
import { useId, useMemo } from "react"
import { type IncrementalData, type Interval, steps, type Trace } from "../../../contracts/compute/incremental"
import type { IncrementalQuery } from "../../../contracts/http/incremental"
import { request } from "../../api/http"
import { type Line, LinePlot } from "../../charts/curves/LinePlot"
import { saveCopy } from "../../editor/documents"
import { type Cell, cellColor, quantity } from "./measurements"
import { RetrySignal } from "./RetrySignal"
import type { ReferenceCycle } from "./useSignalWindow"

type Phase = IncrementalQuery["phase"]
type Step = IncrementalQuery["stepMV"]
export interface IncrementalSettings {
  phase: Phase
  step: Step
  method?: NonNullable<IncrementalQuery["method"]>
  pick?: { id: string; mv: number }
}
interface Props {
  settings: IncrementalSettings
  onChange: (settings: IncrementalSettings) => void
  cell: Cell
  cycle: number
  sourceId: string
  active: boolean
  dark: boolean
  reference?: ReferenceCycle
  onInspect: (target: ReferenceCycle, sample: number) => void
}

const reasons = {
  missing: "同一方向的有效样本不足 8 个，请检查电压、电流、容量和时间缺测。",
  unstable: "没有足够长的近似恒流段。请检查电流方向、记录间断与容量回退。",
  short: "所选区段不足 3 个有效电压区间。可以降低最小电压步长或换一圈。",
  dense: "区间数量超出显示上限。可以切换到实测差分并增大步长。",
  samples: "近恒流连续段不足 30 个有效点。请核对采样时间、电压、电流和容量。",
  span: "连续段的电压跨度不足 0.10 V 或未记录容量变化。",
  bins: "连续有效差分不足 20 箱。可能有采样间隔过大、噪声或工况切换。",
}

function useTrace(
  source: ReferenceCycle | undefined,
  phase: Phase,
  stepMV: Step,
  active: boolean,
  method: NonNullable<IncrementalQuery["method"]>,
) {
  return useQuery({
    queryKey: [
      "signal",
      source?.sourceId,
      source?.fileId,
      source?.digest,
      "incremental",
      source?.cycle,
      phase,
      stepMV,
      method,
    ],
    enabled: active && !!source?.points,
    staleTime: Infinity,
    gcTime: 120_000,
    retry: false,
    queryFn: ({ signal }) => {
      if (!source) throw new Error("请选择记录。")
      const { digest, cycle, sourceId, fileId } = source
      const params = new URLSearchParams({ digest, cycle: String(cycle), phase, stepMV: String(stepMV), method })
      return request<IncrementalData>(`sources/${sourceId}/files/${fileId}/incremental?${params}`, { signal })
    },
  })
}

function nearest(trace: Trace, mv: number) {
  let target: Interval | undefined
  let best = Infinity
  for (const point of trace.intervals) {
    const distance = Math.abs(1000 * point.midpointV - mv)
    if (distance < best) {
      best = distance
      target = point
    }
  }
  return target
}

function TraceDetails({
  trace,
  nominalAh,
  step,
  binned,
}: {
  trace: Trace
  nominalAh: number | null
  step: number
  binned: boolean
}) {
  const { currentA, intervals, start, end } = trace
  const rate = nominalAh && nominalAh > 0 ? Math.abs(currentA) / nominalAh : null
  const median = useMemo(() => {
    const spacings = intervals.map((v) => Math.abs(v.deltaV) * 1000).sort((a, b) => a - b)
    const low = spacings[Math.floor((spacings.length - 1) / 2)]
    const high = spacings[Math.floor(spacings.length / 2)]
    return low !== undefined && high !== undefined ? (low + high) / 2 : null
  }, [intervals])
  return (
    <>
      <span>{`索引 ${start}–${end} · ${quantity(currentA, "A", 3)}${rate === null ? "" : ` (${quantity(rate, "C", 3)})`} · ${intervals.length} 段 · ${binned ? "5 mV 分箱" : `|ΔV| 中位数 ${quantity(median, "mV", 2)}`}`}</span>
      {median !== null && median > step * 2 && (
        <span className="caution" title="实测电压差的中位数超过最小步长的两倍。减小步长无法补充未采集的细节。">
          采样偏疏
        </span>
      )}
    </>
  )
}

export default function IncrementalCapacity({
  cell,
  cycle,
  sourceId,
  reference,
  active,
  dark,
  onInspect,
  settings,
  onChange,
}: Props) {
  const stepId = useId()
  const { phase, pick, method = "measured" } = settings
  const binned = method === "binned"
  const step = binned ? 5 : settings.step
  const { message } = App.useApp()
  const source: ReferenceCycle = {
    sourceId,
    fileId: cell.file.id,
    digest: cell.preview.digest,
    cycle,
    label: `${cell.label} · 第 ${cycle + 1} 条`,
    points: cell.preview.cycles[cycle]?.points ?? 0,
    nominalAh: cell.preview.metadata.nominalAh,
  }
  const primary = useTrace(source, phase, step, active, method)
  const other = useTrace(reference, phase, step, active, method)
  const traces = useMemo(() => {
    const lines: Line[] = []
    const available = new Map<string, Trace>()
    let min = Infinity,
      max = -Infinity
    for (const [index, data] of [primary.data, other.data].entries()) {
      if (!data || !("intervals" in data) || (index === 1 && !reference)) continue
      const id = index ? "参照" : "当前"
      available.set(id, data)
      const points: Line["points"] = data.intervals.map((p) => [p.midpointV * 1000, p.slope])
      min = Math.min(min, points[0]?.[0] ?? min)
      max = Math.max(max, points.at(-1)?.[0] ?? max)
      lines.push({ id, label: id, unit: "Ah/V", color: cellColor(index, dark), dashed: !!index, points })
    }
    return { lines, min: Math.floor(min), max: Math.ceil(max), available }
  }, [primary.data, other.data, dark, reference])
  const { lines, min, max, available } = traces
  const id = pick && available.has(pick.id) ? pick.id : (lines[0]?.id ?? "当前")
  const data = available.get(id)
  const point = data ? nearest(data, pick?.mv ?? (min + max) / 2) : undefined
  const target = id === "参照" ? reference : source
  const download = async () => {
    const records = [...available].map(([id, trace]) => ({ source: id === "当前" ? source : reference, trace }))
    try {
      message.success(
        await saveCopy(
          `dQdV-${cycle + 1}-${phase}-${method}.json`,
          JSON.stringify(
            {
              ...(binned
                ? {
                    method: "batteryland.ica.binned.v1",
                    binMV: 5,
                    smoothingBins: 5,
                    currentTolerance: 0.1,
                    dischargeSign: "positive",
                    deltaAh: "unsmoothed bin median difference",
                    slope: "smoothed magnitude",
                    indices: "range of both adjacent bins",
                  }
                : { method: "batteryland.ica.v1", minStepMV: step, currentTolerance: 0.05, dischargeSign: "negative" }),
              phase,
              units: { voltage: "V", capacity: "Ah", current: "A", slope: "Ah/V" },
              records,
            },
            null,
            2,
          ),
        ),
      )
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) message.error("未能导出增量容量数据。")
    }
  }
  return (
    <>
      <div className="signal-controls incremental-controls">
        <Segmented<Phase>
          aria-label="充放电方向"
          size="small"
          value={phase}
          options={[
            { value: "discharge", label: "放电" },
            { value: "charge", label: "充电" },
          ]}
          onChange={(phase) => onChange({ ...settings, phase, pick: undefined })}
        />
        <Segmented
          size="small"
          aria-label="增量容量算法"
          options={["实测差分", "5 mV 分箱"]}
          value={binned ? "5 mV 分箱" : "实测差分"}
          onChange={(v) =>
            onChange({ ...settings, method: v === "5 mV 分箱" ? "binned" : "measured", pick: undefined })
          }
        />
        {binned ? (
          <span className="context">五箱平滑 · 放电取正</span>
        ) : (
          <>
            <label htmlFor={stepId}>最小电压步长</label>
            <Select<Step>
              id={stepId}
              value={step}
              size="small"
              onChange={(step) => onChange({ ...settings, step })}
              style={{ width: 92 }}
              options={steps.map((value) => ({ value, label: `${value} mV` }))}
            />
          </>
        )}
        <Popover
          trigger={["hover", "click"]}
          content={
            <div className="ica-help">
              {binned ? (
                <>
                  <p>
                    在单一连续近恒流段中，按 5 mV 分箱取容量中位数。要求时间递增、电流同向且相对偏差不超过 10%，至少 30
                    个采样点，电压跨度至少 0.10 V。
                  </p>
                  <p>
                    取最长的连续差分段，至少 20 箱。纵轴为相邻五箱差分的平均值，放电显示正值。ΔQ
                    为平滑前两箱的容量差，索引覆盖这两箱的原始范围。
                  </p>
                </>
              ) : (
                <>
                  <p>
                    取所选方向内容量增量最大的连续近似恒流段。电流相对参考值的偏差不超过
                    5%。跳变、缺测、容量回退或电压反向超过 1 mV 时分段。
                  </p>
                  <p>
                    从实测点起找首个达到步长的后续点，在两点电压中点绘制 ΔQ /
                    ΔV。无插值和平滑。放电容量增加且电压下降时结果为负值。
                  </p>
                </>
              )}
              <p>倍率和分辨率都会影响曲线。请先核对工况及原始信号，避免仅根据峰值推断退化原因。</p>
            </div>
          }
        >
          <Button size="small" type="text" icon={<CircleHelp size={14} />}>
            计算方法
          </Button>
        </Popover>
        <span className="spacer" />
        <Button
          size="small"
          onClick={() => void download()}
          icon={<Download size={13} />}
          disabled={!lines.length || primary.isFetching || other.isFetching}
        >
          导出区间
        </Button>
      </div>
      {(
        [
          [source, primary],
          [reference, other],
        ] as const
      ).map(([target, query], i) => {
        if (!target) return null
        const name = i ? "参照" : "当前"
        const issue = !target.points
          ? "该记录没有采样点。"
          : (query.error?.message ?? (query.data && "reason" in query.data ? reasons[query.data.reason] : undefined))
        if (issue)
          return (
            <Alert
              key={name}
              type="warning"
              title={`${name} · ${issue}`}
              action={query.error && <RetrySignal source={target} error={query.error} />}
            />
          )
        const trace = available.get(name)
        return (
          <div key={name} className="signal-caption context">
            <span style={{ color: cellColor(i, dark) }}>
              {name} · {i ? "虚线" : "实线"}
            </span>
            {trace ? (
              <TraceDetails binned={binned} trace={trace} nominalAh={target.nominalAh} step={step} />
            ) : (
              <Spin size="small" />
            )}
          </div>
        )
      })}
      {!!lines.length && (
        <>
          <LinePlot
            key={phase + method + step}
            dark={dark}
            active={active}
            lines={lines}
            min={min}
            max={max}
            axis="电压（mV）"
            cursor={point ? point.midpointV * 1000 : undefined}
            onPick={(mv, id) => onChange({ ...settings, pick: { id, mv } })}
          />
          <div className="plot-caption context">
            <span>横轴 · 电压 mV</span>
            <span>纵轴 · dQ/dV（Ah/V）</span>
            <span className="spacer" />
            <span>点击曲线查看{binned ? "相邻两箱" : "实测区间"}</span>
          </div>
          {point && target && (
            <div className="readout incremental-readout">
              <strong>
                {id} · {quantity(point.midpointV, "V", 5)}
              </strong>
              <span>ΔQ {quantity(point.deltaAh * 1000, "mAh", 4)}</span>
              <span>ΔV {quantity(1000 * point.deltaV, "mV", 3)}</span>
              <span>
                {binned ? "平滑幅值" : "dQ/dV"} {quantity(point.slope, "Ah/V", 5)}
              </span>
              <span>
                原始索引{" "}
                <button type="button" className="link" onClick={() => onInspect(target, point.first)}>
                  {point.first}
                </button>{" "}
                →{" "}
                <button type="button" className="link" onClick={() => onInspect(target, point.last)}>
                  {point.last}
                </button>
              </span>
            </div>
          )}
        </>
      )}
    </>
  )
}
