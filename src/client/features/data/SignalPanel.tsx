import { Alert, Segmented, Select, Spin } from "antd"
import { RotateCcw } from "lucide-react"
import { useMemo, useState } from "react"
import type { Channel } from "../../../contracts/compute/signals"
import type { SignalWindow } from "../../../contracts/http/signals"
import { type Line, LinePlot, type Point } from "../../charts/curves/LinePlot"
import { count } from "../../ui/format"
import { type Cell, cellColor, measures, quantity } from "./measurements"
import { RetrySignal } from "./RetrySignal"
import { SampleReadout } from "./SampleReadout"
import { SignalGrid } from "./SignalGrid"
import { type ReferenceCycle, type SignalSource, useSignalWindow } from "./useSignalWindow"

export type SignalChannels = [Channel, Channel | undefined]
interface Props {
  channels: SignalChannels
  onChange: (next: SignalChannels) => void
  initialSample?: number
  reference?: ReferenceCycle
  cell: Cell
  cycle: number
  sourceId: string
  active: boolean
  dark: boolean
}

function coverage(data: SignalWindow) {
  return data.sampled
    ? `极值预览 · ${count(data.samples.length)} / ${count(data.end - data.start)} 点`
    : `原始数据 · ${count(data.samples.length)} 点`
}

function points(data: SignalWindow, key: Channel): Point[] {
  const gaps = new Set(data.breaks[key])
  const points: Point[] = []
  for (const [position, index] of data.samples.entries()) {
    // A null sentinel disconnects the line without fabricating a measured value.
    if (gaps.has(position)) points.push([index - 1, null])
    points.push([index, data.values[key][position] ?? null])
  }
  return points
}

function SignalPlot({
  initialSample,
  reference,
  source,
  active,
  dark,
  primary,
  secondary,
  length,
  nextPoints,
}: {
  initialSample?: number
  reference?: ReferenceCycle
  source: SignalSource
  active: boolean
  dark: boolean
  primary: Channel
  secondary?: Channel
  length: number
  nextPoints: number
}) {
  const [index, setIndex] = useState(initialSample ?? 0)
  const [reset, setReset] = useState(0)
  const { bounds, result, range, zoom, updating, overlay, extent, requested } = useSignalWindow(
    source,
    length,
    nextPoints,
    active,
    reference,
  )
  const data = result?.data
  const other = overlay?.data
  const lines = useMemo(() => {
    const lines: Line[] = []
    for (const [dashed, view] of [
      [false, data],
      [true, other],
    ] as const) {
      if (!view) continue
      for (const [index, key] of [primary, secondary].entries()) {
        if (!key) continue
        const { name, unit } = measures[key]
        lines.push({
          id: dashed ? `ref-${key}` : key,
          label: dashed ? `${name}（参照）` : name,
          color: cellColor(index, dark),
          dashed,
          unit,
          points: points(view, key),
        })
      }
    }
    return lines
  }, [data, other, primary, secondary, dark])
  const sample = Math.max(requested.start, Math.min(requested.end - 1, index))
  const full = range.start === 0 && range.end === extent
  return (
    <div ref={bounds} className="signal-view">
      {result?.error && (
        <Alert
          type="error"
          title={`当前循环 · ${result.error.message}`}
          action={<RetrySignal source={source} error={result.error} />}
        />
      )}
      {overlay?.error && (
        <Alert
          type="warning"
          title={`参照 · ${overlay.error.message}`}
          action={reference && <RetrySignal source={reference} error={overlay.error} />}
        />
      )}
      {data || other ? (
        <>
          <LinePlot
            key={reset}
            dark={dark}
            active={active}
            lines={lines}
            axis="采样索引"
            min={0}
            max={extent - 1}
            cursor={sample}
            onPick={(x) => setIndex(Math.round(x))}
            onZoom={zoom}
          />
          <div className="signal-caption context">
            <span>
              采样索引 {count(range.start)} – {count(range.end - 1)}
            </span>
            {updating ? (
              <span>正在读取当前范围…</span>
            ) : (
              <>
                {data && (
                  <span className={data.sampled ? "sampled" : undefined}>
                    {reference && "当前 · "}
                    {coverage(data)}
                  </span>
                )}
                {other && <span className={other.sampled ? "sampled" : undefined}>参照 · {coverage(other)}</span>}
              </>
            )}
            <span className="spacer" />
            {full ? (
              <span className="desktop">拖动滑块缩放 · 点击曲线定位原始点</span>
            ) : (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setReset((n) => n + 1)
                  zoom(0, extent)
                }}
              >
                <RotateCcw size={13} /> 完整循环
              </button>
            )}
          </div>
          {!result?.error && (
            <SampleReadout
              source={source}
              data={data}
              points={length}
              range={requested}
              sample={sample}
              active={active}
              onChange={setIndex}
            />
          )}
          {reference && !overlay?.error && (
            <SampleReadout
              source={reference}
              data={other}
              points={reference.points}
              range={requested}
              sample={sample}
              active={active}
            />
          )}
        </>
      ) : (
        !result?.error &&
        !overlay?.error && (
          <div className="loading-plot">
            <Spin size="small" /> 正在读取信号…
          </div>
        )
      )}
    </div>
  )
}

const candidates: Channel[] = ["voltageV", "currentA", "chargeAh", "dischargeAh", "temperatureC", "timeS"]

export function SignalPanel({
  cell,
  cycle,
  sourceId,
  active,
  dark,
  reference,
  initialSample,
  channels,
  onChange,
}: Props) {
  const [grid, setGrid] = useState(initialSample === undefined)
  const [focus, setFocus] = useState<{ key: string; sample: number }>()
  const [first, second] = channels
  const record = cell.preview.cycles[cycle]
  if (!record?.points || !record.channels.length)
    return <p className="fine-print">本次循环没有有效信号，请选择其他循环。</p>
  const available = (key: Channel) => record.channels.includes(key)
  const primary = available(first) ? first : candidates.find(available)
  if (!primary) return null
  const shared = grid && record.channels.some((key) => key !== "temperatureC" && key !== "timeS")
  const identity = `${cell.file.id}-${cycle}-${reference?.fileId}-${reference?.cycle}`
  const secondary = second && available(second) && second !== primary ? second : undefined
  function options(index: number, other?: Channel) {
    return candidates.map((key) => {
      const { name, unit } = measures[key]
      return {
        value: key,
        disabled: !available(key) || other === key,
        label: (
          <span className="trace-label">
            <i style={{ background: cellColor(index, dark) }} />
            {name} · {unit}
            {!available(key) && "（缺测）"}
          </span>
        ),
      }
    })
  }
  return (
    <>
      <div className="signal-controls">
        <Segmented
          aria-label="单圈显示"
          size="small"
          value={shared ? "同步多图" : "自选信号"}
          options={[
            {
              label: "同步多图",
              value: "同步多图",
              disabled: !record.channels.some((key) => key !== "temperatureC" && key !== "timeS"),
            },
            "自选信号",
          ]}
          onChange={(value) => setGrid(value === "同步多图")}
        />
        {!shared && (
          <>
            <Select
              size="small"
              aria-label="第一信号"
              value={primary}
              options={options(0, secondary)}
              onChange={(key: Channel) => onChange([key, second])}
            />
            <Select
              size="small"
              aria-label="第二信号"
              value={secondary}
              allowClear
              placeholder="叠加信号"
              options={options(1, primary)}
              onChange={(key: Channel | undefined) => onChange([first, key])}
            />
          </>
        )}
        <span className="context">{count(record.points)} 个采样点</span>
        {record.durationS !== null && <span className="context">{quantity(record.durationS / 3600, "h", 2)}</span>}
        {!record.channels.includes("temperatureC") && <span className="context">温度缺测</span>}
      </div>
      {shared ? (
        <SignalGrid
          dark={dark}
          active={active}
          reference={reference}
          key={identity}
          source={{
            sourceId,
            fileId: cell.file.id,
            digest: cell.preview.digest,
            cycle,
            points: record.points,
            durationS: record.durationS,
            nominalAh: cell.preview.metadata.nominalAh,
            label: cell.label,
          }}
          onDetail={(sample) => {
            setFocus({ key: identity, sample })
            setGrid(false)
          }}
        />
      ) : (
        <SignalPlot
          initialSample={focus?.key === identity ? focus.sample : initialSample}
          key={identity}
          reference={reference}
          source={{ sourceId, fileId: cell.file.id, digest: cell.preview.digest, cycle }}
          length={record.points}
          nextPoints={cell.preview.cycles[cycle + 1]?.points ?? 0}
          primary={primary}
          secondary={secondary}
          active={active}
          dark={dark}
        />
      )}
    </>
  )
}
