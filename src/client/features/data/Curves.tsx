import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Checkbox, InputNumber, Segmented, Spin, Tooltip } from "antd"
import { ChevronLeft, ChevronRight, Info, Pin, PinOff } from "lucide-react"
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { Source } from "../../../contracts/http/data"
import { environmentQuery, preparationMessage } from "../../api/environment"
import { RequestError } from "../../api/http"
import { type Line, LinePlot, type Point } from "../../charts/curves/LinePlot"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count } from "../../ui/format"
import { openSettings } from "../../workbench/settingsLocation"
import { CellDetails } from "./CellDetails"
import { CurvePicker } from "./CurvePicker"
import { CycleJump, ReferencePicker, referenceFor } from "./CycleJump"
import type { IncrementalSettings } from "./IncrementalCapacity"
import type { CurveFile, CycleTarget } from "./measurements"
import {
  type Cell,
  cellColor,
  closestCycle,
  type Metric,
  metrics,
  movingAverage,
  ordered,
  quantity,
  retention,
  trajectory,
} from "./measurements"
import { previewReader } from "./queries"
import { type SignalChannels, SignalPanel } from "./SignalPanel"
import { StagePicker } from "./StagePicker"
import { projectSoh, sohBaseline, sohThreshold } from "./soh"
import type { ReferenceCycle } from "./useSignalWindow"
import "./curves.css"

const MultiCycle = feature(() => import("./MultiCycle"))
const IncrementalCapacity = feature(() => import("./IncrementalCapacity"))

interface Props {
  tabId: string
  jump?: CycleTarget
  files: CurveFile[]
  sources: Source[]
  onUpdate: (next: CurveFile[]) => void
  active: boolean
  dark: boolean
}

function Progress({ pending }: { pending: number }) {
  const { data } = useQuery({
    ...environmentQuery("reader"),
    staleTime: 5000,
    refetchInterval: (query) => (query.state.data?.state === "ready" ? false : 1000),
  })
  return (
    <span className="context curve-progress" role="status">
      <Spin size="small" />
      {data?.state === "preparing" ? preparationMessage(data) : `正在读取 ${pending} 个文件…`}
    </span>
  )
}

/** Preserve discontinuities in a numeric cycle axis as well as explicitly missing observations. */
function splitGaps(points: Point[]) {
  const result: Point[] = []
  for (const point of points) {
    const last = result.at(-1)
    if (last && point[0] > last[0] + 1) result.push([last[0] + 1, null])
    result.push(point)
  }
  return result
}

function capacityPlot(cells: Cell[], metric: Metric, smooth: boolean, scatter: boolean, extend?: boolean) {
  const byNumber = cells.every((c) => ordered(c.preview.cycles))
  const unit = metric === "soh" || metric === "retention" ? "%" : "Ah"
  const projections = new Map<string, number>()
  const dashed: Line[] = []
  const lines: Line[] = []
  let min = Infinity
  let max = -Infinity
  const missing: string[] = []
  for (const item of cells) {
    const series = trajectory(item, metric, byNumber)
    if (!series.some((p) => p[1] !== null)) {
      missing.push(item.label)
      continue
    }
    min = Math.min(min, series[0]?.[0] ?? min)
    max = Math.max(max, series.at(-1)?.[0] ?? max)
    const line = { id: item.file.id, label: item.label, color: item.color, unit }
    const average = smooth ? movingAverage(series) : []
    const showAverage = average.some((p) => p[1] !== null)
    lines.push({ ...line, points: scatter ? series : splitGaps(series), scatter, faint: showAverage })
    if (showAverage) lines.push({ ...line, label: `${item.label}（5 圈均值）`, points: average })
    const last = series.at(-1)
    if (byNumber && metric === "soh" && last) {
      const projected = projectSoh(series, item.file.cycles)
      if (projected === undefined) continue
      projections.set(item.file.id, projected)
      dashed.push({
        ...line,
        label: `线性外推 · ${item.label}`,
        points: [last, [projected, sohThreshold]],
        dashed: true,
        projected: true,
      })
    }
  }

  // A nearly horizontal fit can compress the measured data into a few pixels.
  const horizon = Math.ceil(Math.max(max, ...projections.values()))
  const distant = horizon - max > max - min
  const extended = extend ?? !distant
  if (extended) lines.push(...dashed)
  return { lines, min, max: extended ? horizon : max, byNumber, missing, projections, extended, distant }
}

function Comparison({ cells, dark, active, jump }: Pick<Props, "dark" | "active" | "jump"> & { cells: Cell[] }) {
  const [channels, setChannels] = useState<SignalChannels>(["voltageV", "currentA"])
  const [incremental, setIncremental] = useState<IncrementalSettings>({ phase: "discharge", step: 2 })
  const [mode, setMode] = useState<"raw" | "ica" | "multi">("raw")
  const [selected, setSelected] = useState<CycleTarget & { sample?: number }>(
    jump ?? {
      id: cells[0]?.file.id ?? "",
      index: 0,
    },
  )
  // Repeated links can point to the same cycle. Only a new navigation should move the cursor.
  const lastJump = useRef(jump)
  useLayoutEffect(() => {
    if (jump && lastJump.current !== jump) {
      setSelected(jump)
      setMode("raw")
    }
    lastJump.current = jump
  }, [jump])
  const [details, setDetails] = useState(false)
  const [metric, setMetric] = useState<Metric>("soh")
  const [extend, setExtend] = useState<boolean>()
  const [scatter, setScatter] = useState(false)
  const [engine, setEngine] = useState<"WebGL2" | "Canvas">("Canvas")
  const [smooth, setSmooth] = useState(false)
  const [reference, pin] = useState<ReferenceCycle>()
  const pinned = cells.some((c) => c.file.id === reference?.fileId && c.preview.digest === reference.digest)
    ? reference
    : undefined
  const [showEol, setShowEol] = useState(true)
  const { lines, min, max, byNumber, missing, projections, extended, distant } = useMemo(
    () => capacityPlot(cells, metric, smooth, scatter, extend),
    [cells, metric, smooth, scatter, extend],
  )
  const lifetimes = useMemo(
    () =>
      byNumber
        ? cells.flatMap((c) => {
            const label = c.file.cycles
            const first = c.preview.cycles[0]?.number,
              last = c.preview.cycles.at(-1)?.number
            if (label == null || first == null || last == null) return []
            return [
              {
                label: c.label,
                first,
                last,
                outside: label > last || label < first,
                x: label,
                color: c.color,
                symbol: "emptyDiamond",
              },
            ]
          })
        : [],
    [byNumber, cells],
  )
  const markers = useMemo(() => (showEol ? lifetimes.filter((c) => !c.outside) : undefined), [lifetimes, showEol])
  const cell = cells.find((c) => c.file.id === selected.id) ?? cells[0]
  if (!cell) return null
  const { sourceId } = cell.file
  const { cycles, metadata } = cell.preview
  const projected = extended ? projections.get(cell.file.id) : undefined
  const base = sohBaseline(metadata.nominalAh, cell.baseline)
  const index = selected.id === cell.file.id && selected.index < cycles.length ? selected.index : 0
  const cycle = cycles[index]
  if (!cycle) return null
  const sameCycle = pinned?.fileId === cell.file.id && pinned.cycle === index
  const fixReference = () => pin(referenceFor(cell, index))
  const cursor = byNumber && cycle.number !== null ? cycle.number : index + 1
  const pick = (x: number, id: string) => {
    const target = cells.find((c) => c.file.id === id)
    if (target) setSelected({ id, index: closestCycle(target.preview.cycles, x, byNumber) })
  }
  const move = (to: number) => setSelected({ id: cell.file.id, index: Math.max(0, Math.min(cycles.length - 1, to)) })

  return (
    <>
      <div className="curve-tools">
        <h2>退化轨迹</h2>
        <Segmented<Metric>
          aria-label="容量指标"
          value={metric}
          options={(Object.keys(metrics) as Metric[]).map((value) => ({ value, label: metrics[value] }))}
          onChange={setMetric}
        />
        <span className="spacer" />
        {projections.size > 0 && (
          <Tooltip title="以最近 20% 的有效记录（至少 5 条）拟合下降趋势，从末次实测点延伸至 SOH 80%。仅供读图，不修改 EOL。">
            <Checkbox checked={extended} onChange={(e) => setExtend(e.target.checked)}>
              线性外推{distant && "（远期）"}
            </Checkbox>
          </Tooltip>
        )}
        {lifetimes.length > 0 && (
          <Checkbox checked={showEol} onChange={(e) => setShowEol(e.target.checked)}>
            EOL 标记
          </Checkbox>
        )}
        <Checkbox checked={scatter} onChange={(e) => setScatter(e.target.checked)}>
          原始散点
        </Checkbox>
        <Tooltip title="连续 5 个循环的居中平均值。浅色保留原始容量，缺测或不足 5 圈的区间不计算。">
          <Checkbox checked={smooth} onChange={(e) => setSmooth(e.target.checked)}>
            5 圈滑动平均
          </Checkbox>
        </Tooltip>
      </div>
      <div className="cell-legend">
        {cells.map((item) => (
          <button
            key={item.file.id}
            type="button"
            aria-pressed={item === cell}
            title={`${item.file.group}/${item.file.name} · ${count(item.preview.cycles.length)} 次循环`}
            onClick={() => pick(cursor, item.file.id)}
          >
            <i style={{ background: item.color }} />
            <span className="truncate">{item.label}</span>
          </button>
        ))}
        {projected !== undefined && (
          <span className="context">
            虚线 · SOH {sohThreshold}% ≈ 第 {count(Math.round(projected))} 圈
          </span>
        )}
        {metric !== "chargeAh" && metric !== "dischargeAh" && (
          <span className="reference">
            <i />
            {sohThreshold}% 参考线
          </span>
        )}
      </div>
      {missing.length > 0 && (
        <p className="context caution">
          {missing.join("、")} 无可用{metrics[metric]}。
        </p>
      )}
      {lines.length > 0 && (
        <>
          <LinePlot
            active={active}
            dark={dark}
            lines={lines}
            axis={byNumber ? "循环号" : "记录序号"}
            min={min}
            max={max}
            cursor={cursor}
            reference={metric === "soh" || metric === "retention" ? sohThreshold : undefined}
            markers={markers}
            onPick={(x, id) => {
              const measured = cells.find((c) => c.file.id === id)?.preview.cycles.at(-1)?.number
              if (!extended || !projections.has(id) || measured == null || x <= measured + 0.5) pick(x, id)
            }}
            onEngine={setEngine}
          />
          <div className="plot-caption context">
            <span>横轴 · {byNumber ? "原始循环号" : "记录序号（循环号缺失或未递增）"}</span>
            <span>
              {metric === "soh"
                ? "标称容量为基准，缺失时用首个正放电容量"
                : metric === "retention"
                  ? "首个正放电容量为基准"
                  : "单圈最大值 · Ah"}
            </span>
            <span className="spacer" />
            {scatter && <span title="密集散点按需使用 WebGL2，无法启用时由 Canvas 绘制。">散点 · {engine}</span>}
            <span className="desktop">点击轨迹切换电芯与循环</span>
          </div>
        </>
      )}
      {showEol && lifetimes.some((c) => c.outside) && (
        <div className="plot-caption context">
          {lifetimes
            .filter((c) => c.outside)
            .map((c) => (
              <span key={c.label}>
                {c.label} · EOL {count(c.x)} 超出实测范围 {count(c.first)}–{count(c.last)}
              </span>
            ))}
        </div>
      )}
      <section className="cycle-detail">
        <div className="cell-info">
          <h2 className="truncate" title={cell.label}>
            <i style={{ background: cell.color }} />
            {cell.label}
          </h2>
          <span>
            {metadata.cathode ?? "正极未记录"} · {quantity(metadata.nominalAh, "Ah")}
          </span>
          <span>实际 {count(cycles.length)} 圈</span>
          <span>EOL {cell.file.cycles === null ? "—" : `${count(cell.file.cycles)} 圈`}</span>
          <span className="spacer" />
          <button type="button" className="link" onClick={() => setDetails(true)}>
            <Info size={14} /> {cells.length > 1 ? "参数对比" : "电芯信息"}
          </button>
        </div>
        <div className="cycle-controls">
          <Segmented<"raw" | "ica" | "multi">
            aria-label="信号分析方式"
            size="small"
            value={mode}
            onChange={setMode}
            options={[
              { label: "单圈信号", value: "raw" },
              { label: "多圈观察", value: "multi" },
              { label: "增量容量 dQ/dV", value: "ica" },
            ]}
          />
          {mode !== "multi" && (
            <>
              <div className="step-controls">
                <Button
                  size="small"
                  aria-label="上一循环"
                  icon={<ChevronLeft size={15} />}
                  disabled={!index}
                  onClick={() => move(index - 1)}
                />
                <InputNumber
                  size="small"
                  aria-label="循环记录序号"
                  min={1}
                  max={cycles.length}
                  precision={0}
                  controls={false}
                  value={index + 1}
                  onChange={(n) => {
                    if (n !== null) move(n - 1)
                  }}
                />
                <span className="context">/ {count(cycles.length)}</span>
                <Button
                  size="small"
                  aria-label="下一循环"
                  icon={<ChevronRight size={15} />}
                  disabled={index === cycles.length - 1}
                  onClick={() => move(index + 1)}
                />
              </div>
              <CycleJump cell={cell} index={index} onPick={move} />
              <StagePicker cell={cell} onPick={move} />
              <span>放电 {quantity(cycle.dischargeAh, "Ah")}</span>
              <span>SOH {quantity(retention(cycle, base), "%", 2)}</span>
              <span className="spacer" />
              <Button
                size="small"
                icon={pinned ? <PinOff size={13} /> : <Pin size={13} />}
                disabled={!pinned && !cycle.channels.length}
                onClick={() => (pinned ? pin(undefined) : fixReference())}
              >
                {pinned ? "取消参照" : "固定参照"}
              </Button>
            </>
          )}
        </div>
        {pinned && mode !== "multi" && (
          <div className="reference-row context">
            <ReferencePicker cells={cells} reference={pinned} onChange={pin} />
            {sameCycle
              ? "切换循环或电芯即可叠加"
              : mode === "ica"
                ? "按电压轴叠加，各自保留实测区间"
                : "实线为当前，虚线为参照"}
            {!sameCycle && (
              <button
                type="button"
                className="link"
                onClick={() => setSelected({ id: pinned.fileId, index: pinned.cycle })}
              >
                定位参照
              </button>
            )}
          </div>
        )}
        {mode === "multi" ? (
          <AsyncView label="多圈观察">
            <MultiCycle
              key={cell.file.id}
              active={active}
              cell={cell}
              dark={dark}
              onPick={(i) => {
                move(i)
                setMode("raw")
              }}
            />
          </AsyncView>
        ) : mode === "ica" ? (
          <AsyncView label="增量容量">
            <IncrementalCapacity
              settings={incremental}
              onChange={setIncremental}
              cell={cell}
              cycle={index}
              sourceId={sourceId}
              active={active}
              dark={dark}
              reference={sameCycle ? undefined : pinned}
              onInspect={(target, sample) => {
                setSelected({ id: target.fileId, index: target.cycle, sample })
                setMode("raw")
              }}
            />
          </AsyncView>
        ) : (
          <SignalPanel
            channels={channels}
            onChange={setChannels}
            initialSample={selected.sample}
            cell={cell}
            cycle={index}
            sourceId={sourceId}
            active={active}
            dark={dark}
            reference={sameCycle ? undefined : pinned}
          />
        )}
      </section>
      {details && (
        <CellDetails
          cells={cells}
          current={cell}
          byNumber={byNumber}
          cursor={cursor}
          onPick={(id) => pick(cursor, id)}
          onClose={() => setDetails(false)}
        />
      )}
    </>
  )
}

function Curves({ files, tabId, sources, onUpdate, active, dark, jump }: Props) {
  const cache = useQueryClient()
  const read = useMemo(() => previewReader(cache), [cache])
  const results = useQueries({
    queries: files.map((file) => ({
      queryKey: ["preview", tabId, file.sourceId, file.id, file.expected],
      queryFn: ({ signal }: { signal: AbortSignal }) => read(file, signal),
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      staleTime: Infinity,
      gcTime: 0,
    })),
  })
  const pending = results.filter((result) => result.isFetching).length
  const cells: Cell[] = []
  const digests = new Set<string>()
  for (const [i, file] of files.entries()) {
    const preview = results[i]?.data
    if (!preview) continue
    digests.add(preview.digest)
    const name = file.name.replace(/\.pkl$/i, "")
    const label = file.copies > 1 ? `${file.group}/${name}` : name
    const baseline = preview.cycles.find((c) => c.dischargeAh !== null && c.dischargeAh > 0)?.dischargeAh ?? null
    cells.push({ file, label, preview, baseline, color: cellColor(i, dark) })
  }
  return (
    <div className="page curves">
      <CurvePicker sources={sources} files={files} onUpdate={onUpdate} />
      {pending > 0 && active && <Progress pending={pending} />}
      {results.map(
        ({ error, refetch, isFetching }, i) =>
          error && (
            <Alert
              key={files[i]?.id}
              type="warning"
              title={files[i]?.name}
              description={error.message}
              action={
                <>
                  {error instanceof RequestError && error.purpose === "reader" && (
                    <Button type="link" onClick={() => openSettings("reader")}>
                      配置读取环境
                    </Button>
                  )}
                  <Button loading={isFetching} onClick={() => void refetch()}>
                    重试
                  </Button>
                </>
              }
            />
          ),
      )}
      {digests.size < cells.length && (
        <Alert type="warning" title="部分文件的内容完全相同。重叠曲线不能作为独立电芯计数。" />
      )}
      {cells.length > 0 && <Comparison key={files[0]?.id} jump={jump} cells={cells} active={active} dark={dark} />}
    </div>
  )
}

export default memo(Curves)
