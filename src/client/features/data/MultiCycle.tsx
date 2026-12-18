import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Checkbox, InputNumber, Segmented, Spin } from "antd"
import { RotateCcw } from "lucide-react"
import { useMemo, useState } from "react"
import type { Channel } from "../../../contracts/compute/signals"
import type { Cycle, SignalWindow } from "../../../contracts/http/signals"
import { type Line, LinePlot, type Point } from "../../charts/curves/LinePlot"
import { count } from "../../ui/format"
import { type Cell, hasElapsedTime, measures, ordered, signalAxis } from "./measurements"
import { signalRequest } from "./useSignalWindow"

function cycleRange(cycles: Cycle[], byNumber: boolean, start: number, end: number, limit: number) {
  const available: number[] = []
  for (const [i, c] of cycles.entries()) {
    const no = byNumber ? c.number : i + 1
    if (c.points && no !== null && no >= start && no <= end) available.push(i)
  }
  if (available.length <= limit) return available
  const step = (available.length - 1) / (limit - 1)
  return Array.from({ length: limit }, (_, i) => available[Math.round(i * step)]).filter((n) => n !== undefined)
}

/** A few concurrent requests keep the shared signal reader responsive when a long range is open. */
async function windows(cell: Cell, indices: number[], signal: AbortSignal) {
  const sourceId = cell.file.sourceId,
    fileId = cell.file.id,
    digest = cell.preview.digest
  const rows = new Map<number, SignalWindow>()
  const failures = new Map<number, string>()
  const queue = indices.values()
  await Promise.all(
    Array.from({ length: Math.min(3, indices.length) }, async () => {
      for (const cycle of queue) {
        signal.throwIfAborted()
        const points = cell.preview.cycles[cycle]?.points
        if (!points) {
          failures.set(cycle, "该记录没有采样点")
          continue
        }
        const query = signalRequest({ sourceId, fileId, digest, cycle }, { start: 0, end: points }, 768)
        try {
          rows.set(cycle, await query(signal))
        } catch (error) {
          signal.throwIfAborted()
          failures.set(cycle, error instanceof Error ? error.message : "记录读取失败")
        }
      }
    }),
  )
  return { rows: indices.map((i) => rows.get(i)).filter((r) => r !== undefined), failures }
}

function series(rows: SignalWindow[], cell: Cell, keys: Channel[], timed: boolean, numbered: boolean, dark: boolean) {
  const lines: Line[] = []
  let max = 0
  for (const [i, row] of rows.entries()) {
    const number = numbered ? cell.preview.cycles[row.cycle]?.number : row.cycle + 1
    const x = signalAxis(row, timed)
    max = Math.max(max, x.at(-1) ?? 0)
    for (const key of keys) {
      const points: Point[] = []
      const breaks = new Set(row.breaks[key])
      const signal = row.values[key]
      if (!signal.some((v) => v != null)) continue
      for (const [j, value] of signal.entries()) {
        const axis = x[j]
        if (axis === undefined) continue
        if (breaks.has(j)) points.push([axis, null])
        points.push([axis, value])
      }
      lines.push({
        id: String(row.cycle),
        label: `${numbered ? "循环" : "记录"} ${number} · ${measures[key].name}`,
        color: cycleColor(i, rows.length, dark),
        unit: measures[key].unit,
        dashed: key === "chargeAh",
        points,
      })
    }
  }
  return { lines, max }
}

function cycleColor(i: number, n: number, dark: boolean) {
  const hue = Math.round(213 - (197 * i) / Math.max(1, n - 1))
  return `hsl(${hue},${dark ? 80 : 72}%,${dark ? 67 : 39}%)`
}
const plots: { title: string; keys: [Channel, ...Channel[]] }[] = [
  { title: "电压", keys: ["voltageV"] },
  { title: "电流", keys: ["currentA"] },
  { title: "充放电容量", keys: ["dischargeAh", "chargeAh"] },
  { title: "温度", keys: ["temperatureC"] },
]
interface Props {
  cell: Cell
  dark: boolean
  active: boolean
  onPick: (index: number) => void
}

export default function MultiCycle({ cell, active, dark, onPick }: Props) {
  const { cycles, digest } = cell.preview
  const numbered = ordered(cycles)
  const label = numbered ? "循环号" : "记录序号"
  const first = numbered ? (cycles[0]?.number ?? 1) : 1,
    last = numbered ? (cycles.at(-1)?.number ?? cycles.length) : cycles.length
  const [start, setStart] = useState<number | null>(first)
  const [end, setEnd] = useState<number | null>(last)
  const [limit, setLimit] = useState(12)
  const [byTime, setByTime] = useState(true)
  const [reset, setReset] = useState(0)
  const [range, setRange] = useState([first, last] as const)
  const [focus, setFocus] = useState<number>()
  const selection = useMemo(
    () => cycleRange(cycles, numbered, range[0], range[1], limit),
    [cycles, numbered, range, limit],
  )
  const valid = start !== null && end !== null && start <= end && start >= first && end <= last
  const query = useQuery({
    queryKey: ["signal", cell.file.sourceId, cell.file.id, digest, "multi", selection],
    queryFn: ({ signal }) => windows(cell, selection, signal),
    enabled: active && !!selection.length,
    staleTime: Infinity,
    gcTime: 45000,
    retry: false,
  })
  const rows = query.data?.rows ?? []
  const timed = byTime && rows.every((r) => cell.preview.cycles[r.cycle]?.durationS && hasElapsedTime(r))
  const traces = useMemo(
    () => plots.map((p) => ({ ...p, ...series(rows, cell, p.keys, timed, numbered, dark) })),
    [rows, cell, timed, numbered, dark],
  )
  const show = (index: number) => (numbered ? cycles[index]?.number : index + 1)
  return (
    <div className="multi-cycle">
      <div className="cycle-controls">
        <span>{label}</span>
        <InputNumber aria-label="起始循环" min={first} max={last} value={start} onChange={setStart} precision={0} />
        <span>至</span>
        <InputNumber aria-label="结束循环" min={first} max={last} value={end} onChange={setEnd} precision={0} />
        <Button
          type="primary"
          disabled={!valid}
          onClick={() => {
            if (valid) setRange([start, end])
          }}
        >
          应用范围
        </Button>
        <Button
          onClick={() => {
            setStart(first)
            setEnd(last)
            setRange([first, last])
            setReset((v) => v + 1)
          }}
          icon={<RotateCcw size={14} />}
        >
          全程
        </Button>
        <span>叠加上限</span>
        <Segmented<number> options={[12, 24, 48, 100]} value={limit} onChange={setLimit} />
        <Checkbox checked={byTime} onChange={(e) => setByTime(e.target.checked)}>
          按时间对齐
        </Checkbox>
      </div>
      {!valid && (
        <p className="caution">
          请选择 {first} 到 {last} 之间的有效范围。
        </p>
      )}
      {!selection.length ? (
        <p>范围内没有可用的采样记录。</p>
      ) : query.isFetching ? (
        <div className="curve-progress">
          <Spin size="small" /> 读取 {count(selection.length)} 条记录…
        </div>
      ) : null}
      {query.error && <Alert type="error" title={query.error.message} />}
      {!!query.data?.failures.size && (
        <Alert
          type="warning"
          title={`${query.data.failures.size} 条读取失败 · ${query.data.failures.values().next().value}`}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {!!rows.length && (
        <>
          <p className="context">
            范围 {range.join(" – ")} · 按记录顺序均匀选取 {rows.length} 条 · 每条最多 768 个采样点 ·
            {timed
              ? "按每圈起点对齐，单位为分钟"
              : byTime
                ? "部分记录没有连续时间，统一按采样序号对齐"
                : "按采样序号对齐"}{" "}
            · 点击编号查看单圈
          </p>
          <div className="multi-key">
            {rows.map((row, i) => (
              <button
                type="button"
                key={row.cycle}
                onClick={() => onPick(row.cycle)}
                aria-pressed={row.cycle === focus}
                title={`第 ${row.cycle + 1} 条 · ${count(row.end)} 个原始采样点`}
              >
                <i style={{ background: cycleColor(i, rows.length, dark) }} />
                {show(row.cycle)}
              </button>
            ))}
          </div>
          {focus != null && selection.includes(focus) && (
            <Button type="link" onClick={() => onPick(focus)}>
              查看{label} {show(focus)} 的单圈信号
            </Button>
          )}
          {traces.map(
            ({ title, keys, lines, max }) =>
              lines.length > 0 && (
                <section key={title}>
                  <div className="section-heading">
                    <h3>
                      {title} · {measures[keys[0]].unit}
                    </h3>
                    <span className="context">
                      {keys.length > 1 && "实线放电 · 虚线充电 · "}
                      {timed ? "相对时间 / 分钟" : "采样序号"}
                    </span>
                  </div>
                  <LinePlot
                    key={reset + range.join(":") + timed}
                    active={active}
                    dark={dark}
                    lines={lines}
                    fractional={timed}
                    axis={timed ? "分钟" : "采样序号"}
                    min={0}
                    max={max}
                    onPick={(_, id) => setFocus(Number(id))}
                  />
                </section>
              ),
          )}
        </>
      )}
    </div>
  )
}
