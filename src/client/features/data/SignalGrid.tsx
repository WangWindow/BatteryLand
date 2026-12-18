import { useQuery } from "@tanstack/react-query"
import { Alert, Segmented, Spin } from "antd"
import { connect, disconnect } from "echarts/core"
import { useEffect, useId, useMemo, useState } from "react"
import type { Channel } from "../../../contracts/compute/signals"
import type { SignalWindow } from "../../../contracts/http/signals"
import { type Line, LinePlot, type Point } from "../../charts/curves/LinePlot"
import { count } from "../../ui/format"
import { cellColor, hasElapsedTime, measures, signalAxis } from "./measurements"
import { RetrySignal } from "./RetrySignal"
import { type ReferenceCycle, windowQuery } from "./useSignalWindow"

interface Props {
  source: ReferenceCycle
  reference?: ReferenceCycle
  dark: boolean
  active: boolean
  onDetail: (sample: number) => void
}
const channels: Channel[][] = [["voltageV"], ["currentA"], ["dischargeAh", "chargeAh"]]

function series(primary: SignalWindow | undefined, reference: SignalWindow | undefined, timed: boolean, dark: boolean) {
  const all = channels.map((keys) => ({ keys, lines: [] as Line[] }))
  let max = 0
  for (const [dashed, data] of [
    [false, primary],
    [true, reference],
  ] as const) {
    if (!data) continue
    const axis = signalAxis(data, timed)
    max = Math.max(max, axis.at(-1) ?? 0)
    all.forEach(({ keys, lines }, chart) => {
      for (const [offset, key] of keys.entries()) {
        const gaps = new Set(data.breaks[key])
        const points: Point[] = []
        for (const [i, x] of axis.entries()) {
          if (gaps.has(i)) points.push([x, null])
          points.push([x, data.values[key][i] ?? null])
        }
        if (!points.some((p) => p[1] != null)) continue
        const { name, unit } = measures[key]
        lines.push({
          id: key + (dashed ? "-reference" : ""),
          label: name + (dashed ? "（参照）" : ""),
          unit,
          color: cellColor(chart + offset, dark),
          points,
          dashed,
        })
      }
    })
  }
  return { all, max, axis: primary ? signalAxis(primary, timed) : [] }
}

export function SignalGrid({ source, reference, dark, active, onDetail }: Props) {
  const group = useId()
  const [minutes, setMinutes] = useState(true)
  const [cursor, focus] = useState<number>()
  const current = useQuery({ ...windowQuery(source, { start: 0, end: source.points }, 4096), enabled: active })
  const peer = useQuery({
    ...windowQuery(reference ?? source, { start: 0, end: reference?.points ?? 0 }, 4096),
    enabled: active && !!reference,
  })
  const available =
    !!source.durationS &&
    (!current.data || hasElapsedTime(current.data)) &&
    (!reference || (!!reference.durationS && (!peer.data || hasElapsedTime(peer.data))))
  const timed = minutes && available
  const { all, max, axis } = useMemo(
    () => series(current.data, peer.data, timed, dark),
    [current.data, peer.data, timed, dark],
  )
  useEffect(() => {
    if (!active) return
    connect(group)
    return () => {
      disconnect(group)
    }
  }, [active, group])
  const pick = (x: number) => {
    if (!axis.length || x > (axis.at(-1) ?? 0)) return
    let best = 0
    let distance = Infinity
    for (const [i, position] of axis.entries()) {
      const delta = Math.abs(position - x)
      if (delta <= distance) {
        distance = delta
        best = i
      } else break
    }
    focus(best)
  }
  const selected = cursor !== undefined ? current.data?.samples[cursor] : undefined
  const sampled = current.data?.sampled || peer.data?.sampled
  return (
    <>
      <div className="signal-caption context">
        <Segmented
          size="small"
          aria-label="单圈横轴"
          options={[
            { label: "相对分钟", value: "time", disabled: !available },
            { label: "采样索引", value: "sample" },
          ]}
          value={timed ? "time" : "sample"}
          onChange={(v) => setMinutes(v === "time")}
        />
        <span>{timed ? "各自从循环起点计时" : available ? "按原始索引排列" : "时间有缺失或重置，按原始索引排列"}</span>
        {sampled && <span>极值预览，每圈最多 4,096 点</span>}
        <span className="spacer" />
        {selected != null ? (
          <button className="link" type="button" onClick={() => onDetail(selected)}>
            查看当前电池采样 {count(selected)} 的原始数据
          </button>
        ) : (
          <span>拖动滑块同步缩放 · 点击定位采样点</span>
        )}
      </div>
      {current.error && (
        <Alert
          type="error"
          title={current.error.message}
          action={<RetrySignal error={current.error} source={source} />}
        />
      )}
      {reference && peer.error && (
        <Alert
          type="warning"
          title={`参照 · ${peer.error.message}`}
          action={<RetrySignal error={peer.error} source={reference} />}
        />
      )}
      {current.isLoading || peer.isLoading ? (
        <div className="loading-plot">
          <Spin size="small" />
          正在读取单圈采样…
        </div>
      ) : (
        <div className="signal-grid">
          {all.map(({ keys, lines }, i) => (
            <section key={keys.join("-")}>
              <h3>
                {keys.map((c, j) => (
                  <span key={c} style={{ color: cellColor(i + j, dark) }}>
                    {measures[c].name} · {measures[c].unit}
                  </span>
                ))}
              </h3>
              {lines.length ? (
                <LinePlot
                  key={String(timed)}
                  group={group}
                  dark={dark}
                  active={active}
                  lines={lines}
                  min={0}
                  max={max}
                  axis={timed ? "分钟" : "采样索引"}
                  fractional={timed}
                  cursor={cursor === undefined ? undefined : axis[cursor]}
                  onPick={pick}
                />
              ) : (
                <div className="loading-plot">本圈未记录</div>
              )}
            </section>
          ))}
        </div>
      )}
    </>
  )
}
