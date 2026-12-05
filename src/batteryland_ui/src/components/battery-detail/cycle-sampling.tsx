import { Loader2, RotateCw } from "lucide-react"
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react"
import type { CycleSample } from "@/api/client"
import { api } from "@/api/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useInView } from "@/lib/use-in-view"
import { CycleCharts, type MultiCycleRecord } from "./cycle-charts"
import type { CycleRow, CycleSignal } from "./model"
import {
  exactRecorded,
  hasMinuteData,
  MULTI_SERIES_CONCURRENCY,
  MULTI_SERIES_DEFAULT,
  MULTI_SERIES_OPTIONS,
  nearestRecorded,
  recordedCycles,
  selectEvenly,
} from "./model"
import { PendingBlock, SectionHeader, Segmented } from "./panel"

type Mode = "multi" | "single"
type Range = { start: number; end: number }

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const handleAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", handleAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", handleAbort, { once: true })
  })
}

/** Load a bounded overlay of cycle samples through the worker-backed API. */
function useMultiCycleSamples(
  batteryId: string,
  selection: ReturnType<typeof recordedCycles>,
  enabled: boolean,
) {
  const [records, setRecords] = useState<MultiCycleRecord[]>([])
  const [done, setDone] = useState(0)
  const [running, setRunning] = useState(false)
  const tokenRef = useRef(0)

  useEffect(() => {
    if (!enabled || !selection.length) {
      setRecords([])
      setDone(0)
      setRunning(false)
      return
    }
    const token = ++tokenRef.current
    const controller = new AbortController()
    const items = selection
    setRecords(items.map((item) => ({ number: item.number, index: item.index, sample: null, error: null })))
    setDone(0)
    setRunning(true)
    let next = 0
    let frame: number | null = null

    // Twelve samples arrive at slightly different times. Commit them once per
    // animation frame so the three ECharts options are not rebuilt per sample.
    const pending: { position: number; record: MultiCycleRecord }[] = []
    function queue(position: number, record: MultiCycleRecord) {
      pending.push({ position, record })
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        const batch = pending.splice(0, pending.length)
        if (!batch.length || controller.signal.aborted || token !== tokenRef.current) return
        setRecords((current) => {
          const nextRecords = [...current]
          for (const item of batch) nextRecords[item.position] = item.record
          return nextRecords
        })
        setDone((value) => value + batch.length)
      })
    }

    async function worker() {
      while (!controller.signal.aborted) {
        const position = next++
        if (position >= items.length) return
        const item = items[position]
        let sample: CycleSample | null = null
        let failure: string | null = null
        try {
          for (;;) {
            const result = await api.batteryCycleSamples(batteryId, item.index, controller.signal)
            if (result.kind === "ready") {
              sample = result.data
              break
            }
            await wait(1500, controller.signal)
          }
        } catch (error) {
          if (controller.signal.aborted) return
          failure = error instanceof Error ? error.message : "读取失败"
        }
        if (controller.signal.aborted || token !== tokenRef.current) return
        queue(position, { number: item.number, index: item.index, sample, error: failure })
      }
    }

    const workers = Array.from({ length: Math.min(MULTI_SERIES_CONCURRENCY, items.length) }, () => worker())
    void Promise.allSettled(workers).then(() => {
      if (token === tokenRef.current && !controller.signal.aborted) setRunning(false)
    })
    return () => {
      controller.abort()
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [batteryId, enabled, selection])

  return { records, done, running }
}

function CycleColorbar({ records }: { records: MultiCycleRecord[] }) {
  if (!records.length) return null
  const first = records[0]?.number
  const last = records.at(-1)?.number
  return (
    <div
      className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground"
      role="img"
      aria-label={`Cycle 编号色条：Cycle ${first} 到 Cycle ${last}`}
    >
      <span className="shrink-0">Cycle</span>
      <span className="shrink-0 font-mono tabular-nums">{first}</span>
      <span
        className="h-1.5 min-w-16 flex-1 rounded-full bg-[linear-gradient(90deg,var(--chart-1),var(--chart-3),var(--chart-5))]"
        aria-hidden="true"
      />
      <span className="shrink-0 font-mono tabular-nums">{last}</span>
    </div>
  )
}

export function CycleSampling({
  batteryId,
  rows,
  eolLabel,
  mode,
  currentIndex,
  referenceIndex,
  current,
  reference,
  samplePending,
  sampleError,
  referencePending,
  referenceError,
  pending = false,
  error,
  onModeChange,
  onSelectIndex,
  onSelectReference,
  onRetry,
  onRetrySample,
}: {
  batteryId: string
  rows: CycleRow[]
  eolLabel: number | null
  mode: Mode
  currentIndex: number | null
  referenceIndex: number | null
  current: CycleSample | null
  reference: CycleSample | null
  samplePending: boolean
  sampleError: unknown
  referencePending: boolean
  referenceError: unknown
  pending?: boolean
  error?: unknown
  onModeChange: (mode: Mode) => void
  onSelectIndex: (index: number) => void
  onSelectReference: (index: number | null) => void
  onRetry: () => void
  onRetrySample: () => void
}) {
  const fullRange = useMemo(() => {
    const recorded = recordedCycles(rows, 1, Number.MAX_SAFE_INTEGER)
    return recorded.length
      ? {
          start: recorded[0].number,
          end: recorded.at(-1)?.number ?? recorded[0].number,
          count: recorded.length,
        }
      : null
  }, [rows])
  const [chartAreaRef, inView] = useInView<HTMLDivElement>("0px", true, pending ? "pending" : "ready")
  const [rangeInputs, setRangeInputs] = useState({ start: "", end: "" })
  const [appliedRange, setAppliedRange] = useState<Range | null>(null)
  const [limit, setLimit] = useState<number>(MULTI_SERIES_DEFAULT)
  const [signal, setSignal] = useState<CycleSignal>("discharge")
  const [rangeMessage, setRangeMessage] = useState("")

  useEffect(() => {
    if (!fullRange) {
      setRangeInputs({ start: "", end: "" })
      setAppliedRange(null)
      return
    }
    setRangeInputs({ start: String(fullRange.start), end: String(fullRange.end) })
    setAppliedRange({ start: fullRange.start, end: fullRange.end })
    setRangeMessage("")
  }, [fullRange])

  const available = useMemo(
    () => (appliedRange ? recordedCycles(rows, appliedRange.start, appliedRange.end) : []),
    [rows, appliedRange],
  )
  const selection = useMemo(() => selectEvenly(available, limit), [available, limit])
  // The overlay is twelve worker-backed sample requests; only start it when the
  // section approaches the viewport.
  const multi = useMultiCycleSamples(batteryId, selection, mode === "multi" && !pending && inView)
  const drawable = multi.records.filter((record) => record.sample && hasMinuteData(record.sample))
  const failed = multi.records.filter((record) => record.error)
  const missingMinute = multi.records
    .filter((record) => record.sample && !hasMinuteData(record.sample))
    .map((record) => record.number)

  const [sliderIndex, setSliderIndex] = useState(currentIndex ?? 0)
  const sliderTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (currentIndex != null) setSliderIndex(currentIndex)
  }, [currentIndex])
  useEffect(
    () => () => {
      if (sliderTimer.current != null) window.clearTimeout(sliderTimer.current)
    },
    [],
  )
  const currentNumber = currentIndex != null ? (rows[currentIndex]?.number ?? null) : null
  const sliderNumber = rows[sliderIndex]?.number ?? null
  const currentLabel = currentNumber != null ? `Cycle ${currentNumber.toLocaleString("zh-CN")}` : "—"
  const referenceNumber = referenceIndex != null ? (rows[referenceIndex]?.number ?? null) : null

  const [jumpInput, setJumpInput] = useState("")
  const [jumpMessage, setJumpMessage] = useState("")
  useEffect(() => {
    if (currentNumber != null) setJumpInput(String(currentNumber))
  }, [currentNumber])
  const [referenceInput, setReferenceInput] = useState("")
  const [referenceMessage, setReferenceMessage] = useState("")
  useEffect(() => {
    setReferenceInput(referenceNumber != null ? String(referenceNumber) : "")
  }, [referenceNumber])

  function jumpToNumber(target: number) {
    const match = nearestRecorded(rows, target)
    if (!match) {
      setJumpMessage("当前电池没有可用的实际 Cycle 编号。")
      return
    }
    setSliderIndex(match.index)
    onSelectIndex(match.index)
    setJumpMessage(
      match.number === target ? "" : `未记录 Cycle ${target}；已跳到最近的 Cycle ${match.number}。`,
    )
  }

  function submitRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const start = Number(rangeInputs.start.trim())
    const end = Number(rangeInputs.end.trim())
    if (
      !rangeInputs.start.trim() ||
      !rangeInputs.end.trim() ||
      !Number.isInteger(start) ||
      !Number.isInteger(end)
    ) {
      setRangeMessage("请输入整数起止 Cycle。")
      return
    }
    if (start < 1 || end < start) {
      setRangeMessage("起始 Cycle 需大于 0，且不大于结束 Cycle。")
      return
    }
    setRangeMessage("")
    setAppliedRange({ start, end })
  }

  function resetRange() {
    if (!fullRange) return
    setRangeInputs({ start: String(fullRange.start), end: String(fullRange.end) })
    setAppliedRange({ start: fullRange.start, end: fullRange.end })
    setRangeMessage("")
  }

  function submitJump(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const target = Number(jumpInput.trim())
    if (!jumpInput.trim() || !Number.isInteger(target) || target < 1) {
      setJumpMessage("请输入大于 0 的整数 Cycle。")
      return
    }
    const exact = exactRecorded(rows, target)
    if (!exact) {
      const nearest = nearestRecorded(rows, target)
      setJumpMessage(
        nearest ? `未记录 Cycle ${target}；最近的是 Cycle ${nearest.number}。` : "没有可跳转的 Cycle。",
      )
      return
    }
    setJumpMessage("")
    setSliderIndex(exact.index)
    onSelectIndex(exact.index)
  }

  function submitReference(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const target = Number(referenceInput.trim())
    if (!referenceInput.trim() || !Number.isInteger(target) || target < 1) {
      setReferenceMessage("请输入大于 0 的整数 Cycle。")
      return
    }
    const exact = exactRecorded(rows, target)
    if (!exact) {
      const nearest = nearestRecorded(rows, target)
      setReferenceMessage(
        nearest ? `未记录 Cycle ${target}；最近的是 Cycle ${nearest.number}。` : "没有可用的对照 Cycle。",
      )
      return
    }
    if (exact.index === referenceIndex) {
      setReferenceMessage("该 Cycle 已作为对照。")
      return
    }
    setReferenceMessage("")
    setReferenceInput(String(exact.number))
    onSelectReference(exact.index)
  }

  const dirtyRange =
    fullRange != null &&
    (rangeInputs.start !== String(fullRange.start) || rangeInputs.end !== String(fullRange.end))

  return (
    <section className="mt-8" aria-labelledby="cycle-sampling-title">
      <SectionHeader
        id="cycle-sampling-title"
        title="Cycle 采样曲线"
        description="叠加观察多圈采样，或切到单圈查看具体 Cycle 的电压、电流和容量。"
        actions={
          <Segmented
            label="Cycle 查看模式"
            value={mode}
            onChange={(next) => onModeChange(next)}
            options={[
              { value: "multi", label: "多圈观察" },
              { value: "single", label: "单圈查看" },
            ]}
          />
        }
      />
      {pending ? (
        <div className="mt-3 rounded-lg border border-border bg-card">
          <PendingBlock label="电池文件读取完成后显示采样曲线…" />
        </div>
      ) : error ? (
        <div className="mt-3 flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card px-6 py-10 text-center">
          <p className="text-sm text-destructive">
            {error instanceof Error ? error.message : "循环采样读取失败。"}
          </p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            重试
          </Button>
        </div>
      ) : mode === "multi" ? (
        <div className="mt-3 rounded-lg border border-border bg-card">
          <form
            className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-border px-3 py-2.5"
            onSubmit={submitRange}
            aria-label="多圈观察范围"
          >
            <label
              htmlFor="multi-start-cycle"
              className="flex flex-col gap-1 text-[11px] text-muted-foreground"
            >
              起始 Cycle
              <Input
                id="multi-start-cycle"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                className="h-7 w-24 tabular-nums"
                value={rangeInputs.start}
                onChange={(event) => setRangeInputs({ ...rangeInputs, start: event.target.value })}
              />
            </label>
            <label
              htmlFor="multi-end-cycle"
              className="flex flex-col gap-1 text-[11px] text-muted-foreground"
            >
              结束 Cycle
              <Input
                id="multi-end-cycle"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                className="h-7 w-24 tabular-nums"
                value={rangeInputs.end}
                onChange={(event) => setRangeInputs({ ...rangeInputs, end: event.target.value })}
              />
            </label>
            <label
              htmlFor="multi-capacity-signal"
              className="flex flex-col gap-1 text-[11px] text-muted-foreground"
            >
              容量信号
              <NativeSelect
                id="multi-capacity-signal"
                size="sm"
                value={signal}
                onChange={(event) => setSignal(event.target.value as CycleSignal)}
              >
                <NativeSelectOption value="discharge">放电容量</NativeSelectOption>
                <NativeSelectOption value="charge">充电容量</NativeSelectOption>
              </NativeSelect>
            </label>
            <label
              htmlFor="multi-series-limit"
              className="flex flex-col gap-1 text-[11px] text-muted-foreground"
            >
              叠加条数
              <NativeSelect
                id="multi-series-limit"
                size="sm"
                value={String(limit)}
                onChange={(event) => setLimit(Number(event.target.value))}
              >
                {MULTI_SERIES_OPTIONS.map((option) => (
                  <NativeSelectOption key={option} value={String(option)}>
                    {option} 条
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <Button type="submit" size="sm">
              显示曲线
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!fullRange || !dirtyRange}
              onClick={resetRange}
            >
              恢复默认范围
            </Button>
            <p className="ml-auto text-xs text-muted-foreground" role="status" aria-live="polite">
              {rangeMessage}
            </p>
          </form>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 pt-2.5 text-xs text-muted-foreground">
            <p>
              已绘制 <strong className="font-medium text-foreground tabular-nums">{drawable.length}</strong>{" "}
              条／范围内{" "}
              <strong className="font-medium text-foreground tabular-nums">{available.length}</strong>{" "}
              条已记录 Cycle
              {available.length > selection.length && `（均匀选取 ${selection.length} 条）`}
              {multi.running && `；已读取 ${multi.done}/${selection.length} 条`}。
            </p>
            <p className="tabular-nums">
              {fullRange
                ? `完整详细记录范围：Cycle ${fullRange.start.toLocaleString("zh-CN")}–${fullRange.end.toLocaleString("zh-CN")}（共 ${fullRange.count.toLocaleString("zh-CN")} 个编号）`
                : "当前电池没有可用的实际 Cycle 编号"}
            </p>
          </div>
          {failed.length > 0 && (
            <p className="px-3 pt-1 text-xs text-destructive">
              读取失败：{failed.map((record) => `Cycle ${record.number}`).join("、")}。
            </p>
          )}
          {missingMinute.length > 0 && (
            <p className="px-3 pt-1 text-xs text-muted-foreground">
              缺少可用分钟时间（未绘制）：Cycle {missingMinute.join("、")}。
            </p>
          )}
          {selection.length > 0 && <CycleColorbar records={multi.records} />}
          <div ref={chartAreaRef} className="p-3">
            {selection.length === 0 ? (
              <div className="flex h-[220px] items-center justify-center text-sm text-muted-foreground">
                {available.length === 0 ? "所选范围没有详细记录，请调整范围。" : "选择范围后显示曲线。"}
              </div>
            ) : multi.running && drawable.length === 0 ? (
              <PendingBlock label={`正在读取 ${selection.length} 条 Cycle 采样…`} className="h-[220px]" />
            ) : null}
            {selection.length > 0 && (drawable.length > 0 || !multi.running) && (
              <CycleCharts
                mode="multi"
                records={multi.records}
                signal={signal}
                current={null}
                reference={null}
                referencePending={false}
              />
            )}
            {selection.length > 0 && multi.running && drawable.length > 0 && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                正在继续读取 {multi.done}/{selection.length} 条…
              </p>
            )}
            {selection.length > 0 && (
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">查看选中的 Cycle 编号</summary>
                <p className="mt-1 leading-relaxed break-words">
                  {selection.map((item) => item.number.toLocaleString("zh-CN")).join("、")}
                </p>
              </details>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-3 rounded-lg border border-border bg-card">
          <div className="flex flex-col gap-3 border-b border-border px-3 py-2.5">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className="flex shrink-0 items-baseline gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1">
                  <span className="text-[11px] text-muted-foreground">当前 Cycle</span>
                  <strong className="text-base leading-none font-semibold tabular-nums">
                    {currentNumber?.toLocaleString("zh-CN") ?? "—"}
                  </strong>
                </div>
                <input
                  type="range"
                  aria-label="选择 Cycle"
                  aria-valuetext={sliderNumber != null ? `Cycle ${sliderNumber}` : undefined}
                  className="h-1.5 w-full min-w-32 cursor-pointer accent-primary"
                  min={0}
                  max={Math.max(0, rows.length - 1)}
                  step={1}
                  value={Math.min(sliderIndex, Math.max(0, rows.length - 1))}
                  disabled={!rows.length}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    setSliderIndex(next)
                    if (sliderTimer.current != null) window.clearTimeout(sliderTimer.current)
                    sliderTimer.current = window.setTimeout(() => onSelectIndex(next), 140)
                  }}
                />
              </div>
              <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
                {sliderIndex !== currentIndex && sliderNumber != null
                  ? `正在选择 Cycle ${sliderNumber}…`
                  : samplePending
                    ? "正在读取采样记录…"
                    : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
              <form className="flex flex-wrap items-end gap-2" onSubmit={submitJump}>
                <label
                  htmlFor="single-jump-cycle"
                  className="flex flex-col gap-1 text-[11px] text-muted-foreground"
                >
                  跳转到 Cycle
                  <Input
                    id="single-jump-cycle"
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    aria-label="输入实际 cycle 编号"
                    className="h-7 w-28 tabular-nums"
                    value={jumpInput}
                    onChange={(event) => setJumpInput(event.target.value)}
                  />
                </label>
                <Button type="submit" size="sm" variant="outline">
                  显示该 Cycle
                </Button>
                <span className="max-w-64 text-xs text-muted-foreground" role="status" aria-live="polite">
                  {jumpMessage}
                </span>
              </form>
              <fieldset className="m-0 flex flex-wrap items-center gap-1 border-0 p-0" aria-label="快速跳转">
                <legend className="sr-only">快速跳转</legend>
                {[1, 5, 20, 100].map((number) => (
                  <Button
                    key={number}
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => jumpToNumber(number)}
                  >
                    {number}
                  </Button>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={eolLabel == null}
                  title={eolLabel == null ? "数据集未提供 EOL 标签" : undefined}
                  onClick={() => eolLabel != null && jumpToNumber(eolLabel)}
                >
                  EOL 附近
                </Button>
              </fieldset>
              <form className="flex flex-wrap items-end gap-2 lg:ml-auto" onSubmit={submitReference}>
                <label
                  htmlFor="single-reference-cycle"
                  className="flex flex-col gap-1 text-[11px] text-muted-foreground"
                >
                  对照 Cycle
                  <Input
                    id="single-reference-cycle"
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    aria-label="输入对照 Cycle 的实际编号"
                    className="h-7 w-28 tabular-nums"
                    value={referenceInput}
                    onChange={(event) => setReferenceInput(event.target.value)}
                  />
                </label>
                <Button type="submit" size="sm" variant="outline">
                  加入对照
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={referenceIndex == null}
                  onClick={() => {
                    setReferenceMessage("")
                    onSelectReference(null)
                  }}
                >
                  清除对照
                </Button>
                <span className="max-w-56 text-xs text-muted-foreground" role="status" aria-live="polite">
                  {referenceMessage}
                </span>
              </form>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pt-2.5 text-xs text-muted-foreground">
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
            <span className="ml-auto">容量图：紫色充电、绿色放电</span>
          </div>
          <div className="p-3">
            {sampleError ? (
              <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                <p className="text-sm text-destructive">
                  {sampleError instanceof Error ? sampleError.message : "当前 Cycle 采样读取失败。"}
                </p>
                <Button variant="outline" size="sm" onClick={onRetrySample}>
                  <RotateCw aria-hidden="true" />
                  重试
                </Button>
              </div>
            ) : samplePending && !current ? (
              <PendingBlock label={`正在读取 ${currentLabel} 的采样记录…`} />
            ) : !current ? (
              <div className="flex h-[220px] items-center justify-center text-sm text-muted-foreground">
                当前电池没有可显示的采样曲线。
              </div>
            ) : (
              <CycleCharts
                mode="single"
                records={[]}
                signal={signal}
                current={current}
                reference={reference}
                referencePending={referencePending}
              />
            )}
            {referenceError != null && (
              <p className="mt-2 text-xs text-destructive">
                对照 Cycle 读取失败：{referenceError instanceof Error ? referenceError.message : "未知错误"}
                ；当前曲线保留。
              </p>
            )}
            {current && (
              <p className="mt-2 text-xs text-muted-foreground">
                当前 Cycle 有 {current.point_count.toLocaleString("zh-CN")} 个原始采样点；图中每圈最多展示约
                1,800 个点。
                {reference
                  ? reference.time_unit === "min" && current.time_unit === "min"
                    ? " 对照按各自循环起点计算分钟。"
                    : " 至少一圈没有分钟时间，统一按采样序号比较。"
                  : ""}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
