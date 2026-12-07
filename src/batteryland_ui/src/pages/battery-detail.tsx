import { useQuery } from "@tanstack/react-query"
import { BatteryMedium, CircleAlert, Loader2, RotateCw } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { api, CYCLE_CHART_MAX_POINTS } from "@/api/client"
import type { Battery, Schema } from "@/api/types"
import { BatteryPicker } from "@/components/battery-detail/battery-picker"
import { CapacityTrajectory } from "@/components/battery-detail/capacity-trajectory"
import { BatteryConditions } from "@/components/battery-detail/conditions"
import { CycleSampling } from "@/components/battery-detail/cycle-sampling"
import { IncrementalCapacityPanel } from "@/components/battery-detail/incremental-capacity"
import { cycleRows, exactRecorded, stripPkl } from "@/components/battery-detail/model"
import { BatterySummary } from "@/components/battery-detail/summary"
import {
  type CycleWindow,
  isDecimatedCycles,
  useCycleZoomWindow,
} from "@/components/battery-detail/use-cycle-window"
import { Empty, ErrorNotice, Loading, Modal } from "@/components/common"
import { PageHeader } from "@/components/layout"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

type Summary = Schema["BatteryAnalysisSummary"]
type Mode = "multi" | "single"
type Unit = "relative" | "absolute"
type WindowMode = "all" | "early" | "eol"
type Phase = "charge" | "discharge"

const INTERVAL = 1500

function isPendingResponse(response: { kind: string; data?: Summary } | undefined): boolean {
  return (
    response?.kind === "pending" ||
    (response?.kind === "ready" &&
      (response.data?.status === "queued" || response.data?.status === "running"))
  )
}

function analysisFailure(response: { kind: string; data?: Summary } | undefined): Error | null {
  if (response?.kind !== "ready" || !response.data) return null
  if (response.data.status === "failed" || response.data.status === "missing") {
    return new Error(
      response.data.error ??
        (response.data.status === "missing" ? "电池源文件不可用。" : "电池文件分析失败。"),
    )
  }
  return null
}

function useAnalysis(id: string | null) {
  return useQuery({
    queryKey: ["battery-detail", "analysis", id],
    enabled: Boolean(id),
    queryFn: ({ signal }) => api.batteryAnalysis(id as string, signal),
    refetchInterval: (query) =>
      query.state.status === "error" ? false : query.state.data?.kind === "pending" ? INTERVAL : false,
  })
}

function useCycles(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["battery-detail", "cycles", id],
    enabled: enabled && Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) => api.batteryCycles(id as string, 0, undefined, CYCLE_CHART_MAX_POINTS, signal),
    refetchInterval: (query) =>
      query.state.status === "error" ? false : query.state.data?.kind === "pending" ? INTERVAL : false,
  })
}

function useSample(id: string, index: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ["battery-detail", "sample", id, index],
    enabled: enabled && index != null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) => api.batteryCycleSamples(id, index as number, signal),
    refetchInterval: (query) =>
      query.state.status === "error" ? false : query.state.data?.kind === "pending" ? INTERVAL : false,
  })
}

const EMPTY_PICKER_DESCRIPTION = "选择数据来源和一块电池。"

export default function BatteryDetailPage() {
  const [params, setParams] = useSearchParams()
  const batteryId = params.get("battery")?.trim() || null
  const sources = useQuery({
    queryKey: ["sources"],
    queryFn: ({ signal }) => api.sources(signal),
  })

  function openBattery(battery: Battery) {
    const next = new URLSearchParams(params)
    next.set("battery", battery.id)
    setParams(next, { replace: true })
  }

  if (!batteryId) {
    return (
      <div className="ui-root">
        <PageHeader title="电池详情" description={EMPTY_PICKER_DESCRIPTION} />
        <ErrorNotice error={sources.error} />
        {sources.isPending ? (
          <Loading label="正在读取数据来源" />
        ) : !sources.data?.items.length ? (
          <Empty title="还没有可浏览的数据来源">
            <p className="text-sm text-muted-foreground">等待后台完成数据目录扫描后即可选择电池。</p>
          </Empty>
        ) : (
          <BatteryPicker sources={sources.data.items} onSelect={openBattery} />
        )}
      </div>
    )
  }

  return (
    <BatteryDetailView
      key={batteryId}
      batteryId={batteryId}
      onChangeBattery={(battery) => openBattery(battery)}
    />
  )
}

function BatteryDetailView({
  batteryId,
  onChangeBattery,
}: {
  batteryId: string
  onChangeBattery: (battery: Battery) => void
}) {
  const sources = useQuery({
    queryKey: ["sources"],
    queryFn: ({ signal }) => api.sources(signal),
  })
  const identity = useQuery({
    queryKey: ["battery-detail", "battery", batteryId],
    queryFn: ({ signal }) => api.battery(batteryId, signal),
  })
  const analysis = useAnalysis(batteryId)
  const response = analysis.data
  const summary = response?.kind === "ready" && response.data.status === "ready" ? response.data : null
  const analysisPending = analysis.isPending || isPendingResponse(response)
  const failure = (analysis.error as Error | null) ?? analysisFailure(response)

  const [mode, setMode] = useState<Mode>("multi")
  const [unit, setUnit] = useState<Unit>("relative")
  const [windowMode, setWindowMode] = useState<WindowMode>("all")
  const [currentIndex, setCurrentIndex] = useState<number | null>(null)
  const [referenceIndex, setReferenceIndex] = useState<number | null>(null)
  const [phase, setPhase] = useState<Phase>("charge")
  const [pickerOpen, setPickerOpen] = useState(false)
  const [comparePickerOpen, setComparePickerOpen] = useState(false)
  const [compareId, setCompareId] = useState<string | null>(null)
  const [labels, setLabels] = useState<Record<string, number | null | undefined>>({})

  const cycles = useCycles(batteryId, Boolean(summary && (summary.cycle_count ?? 0) > 0))
  const rows = useMemo(
    () => cycleRows(cycles.data?.kind === "ready" ? cycles.data.data : undefined),
    [cycles.data],
  )
  const cyclesPending =
    Boolean(summary && (summary.cycle_count ?? 0) > 0) &&
    (cycles.isPending || cycles.data?.kind === "pending")
  const cyclesFailure = (cycles.error as Error | null) ?? null
  const [zoomWindow, setZoomWindow] = useState<CycleWindow | null>(null)
  const handleZoomWindow = useCallback((next: CycleWindow | null) => setZoomWindow(next), [])
  const sourceName =
    sources.data?.items.find((source) => source.id === (summary?.source_id ?? identity.data?.source_id))
      ?.name ?? "未知来源"

  useEffect(() => {
    if (summary) {
      setLabels((current) =>
        current[batteryId] === (summary.label ?? null)
          ? current
          : { ...current, [batteryId]: summary.label ?? null },
      )
    }
  }, [summary, batteryId])

  useEffect(() => {
    if (mode === "single" && currentIndex == null && rows.length) setCurrentIndex(0)
  }, [mode, currentIndex, rows.length])

  useEffect(() => {
    if (currentIndex != null && currentIndex >= rows.length) {
      setCurrentIndex(rows.length ? rows.length - 1 : null)
    }
    if (referenceIndex != null && referenceIndex >= rows.length) setReferenceIndex(null)
  }, [rows, currentIndex, referenceIndex])

  const currentNumber = currentIndex != null ? (rows[currentIndex]?.number ?? null) : null
  const referenceNumber = referenceIndex != null ? (rows[referenceIndex]?.number ?? null) : null
  // Keep one sample warm so switching to single-cycle mode is instant; the
  // multi-cycle overlay itself starts only when its section approaches view.
  const previewIndex = mode === "single" ? currentIndex : rows.length ? 0 : null
  const sample = useSample(batteryId, previewIndex, Boolean(summary))
  const referenceSample = useSample(batteryId, referenceIndex, mode === "single" && Boolean(summary))
  const currentSample = sample.data?.kind === "ready" ? sample.data.data : null
  const referenceData = referenceSample.data?.kind === "ready" ? referenceSample.data.data : null
  const samplePending = sample.isPending || sample.data?.kind === "pending"
  const referencePending =
    referenceIndex != null && (referenceSample.isPending || referenceSample.data?.kind === "pending")
  const sampleError = sample.error
  const referenceError = referenceSample.error

  const comparison = useAnalysis(compareId)
  const compareResponse = comparison.data
  const compareSummary =
    compareResponse?.kind === "ready" && compareResponse.data.status === "ready" ? compareResponse.data : null
  const compareFailure = (comparison.error as Error | null) ?? analysisFailure(compareResponse)
  const compareCycles = useCycles(compareId, Boolean(compareSummary && (compareSummary.cycle_count ?? 0) > 0))
  const compareRows = useMemo(
    () => cycleRows(compareCycles.data?.kind === "ready" ? compareCycles.data.data : undefined),
    [compareCycles.data],
  )
  // Exact zoom-window refetches, only for series the backend had decimated.
  const cyclesDecimated = isDecimatedCycles(cycles.data?.kind === "ready" ? cycles.data.data : undefined)
  const compareCyclesDecimated = isDecimatedCycles(
    compareCycles.data?.kind === "ready" ? compareCycles.data.data : undefined,
  )
  const cycleWindow = useCycleZoomWindow({ batteryId, window: zoomWindow, decimated: cyclesDecimated })
  const compareCycleWindow = useCycleZoomWindow({
    batteryId: compareId,
    window: zoomWindow,
    decimated: compareCyclesDecimated,
  })
  const currentPlotRows = useMemo(() => cycleRows(cycleWindow.page), [cycleWindow.page])
  const comparisonPlotRows = useMemo(() => cycleRows(compareCycleWindow.page), [compareCycleWindow.page])
  const compareCyclesPending =
    Boolean(compareSummary && (compareSummary.cycle_count ?? 0) > 0) &&
    (compareCycles.isPending || compareCycles.data?.kind === "pending")
  const comparisonPending =
    Boolean(compareId) && (comparison.isPending || isPendingResponse(compareResponse) || compareCyclesPending)
  const comparisonError = compareFailure ?? (compareCycles.error as Error | null) ?? null
  const compareSourceName =
    sources.data?.items.find((source) => source.id === compareSummary?.source_id)?.name ?? "未知来源"

  useEffect(() => {
    if (compareSummary && compareId) {
      setLabels((current) =>
        current[compareId] === (compareSummary.label ?? null)
          ? current
          : { ...current, [compareId]: compareSummary.label ?? null },
      )
    }
  }, [compareSummary, compareId])

  const headerName = summary?.file_name ?? identity.data?.file_name ?? null

  function selectIndex(index: number | null) {
    if (index == null) {
      setCurrentIndex(null)
      return
    }
    const clamped = Math.max(0, Math.min(index, Math.max(0, rows.length - 1)))
    setCurrentIndex(clamped)
  }

  function selectCycleNumber(number: number) {
    // A click inside a zoomed window reports an exact cycle that the decimated
    // full-range rows may not contain; consult the window rows first.
    const match = exactRecorded(currentPlotRows, number) ?? exactRecorded(rows, number)
    if (!match) return
    setMode("single")
    setCurrentIndex(match.index)
  }

  function changeMode(next: Mode) {
    setMode(next)
    if (next === "single" && currentIndex == null && rows.length) setCurrentIndex(0)
  }

  function chooseComparison(battery: Battery) {
    setComparePickerOpen(false)
    if (battery.id === batteryId) return
    setCompareId(battery.id)
  }

  function retryAnalysis() {
    void analysis.refetch()
    if ((summary?.cycle_count ?? 0) > 0) void cycles.refetch()
  }

  function retryComparison() {
    void comparison.refetch()
    if ((compareSummary?.cycle_count ?? 0) > 0) void compareCycles.refetch()
  }

  return (
    <div className="ui-root">
      <PageHeader
        title={headerName ? stripPkl(headerName) : "电池详情"}
        description={
          headerName
            ? `${sourceName} · ${headerName}`
            : analysisPending
              ? "正在读取电池信息…"
              : `${sourceName} · 电池详情`
        }
        actions={
          <Button variant="outline" onClick={() => setPickerOpen(true)}>
            <BatteryMedium aria-hidden="true" />
            更换电池
          </Button>
        }
      />
      <ErrorNotice error={sources.error ?? identity.error} />

      {failure ? (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/5 px-4 py-3">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>电池文件读取失败</AlertTitle>
          <AlertDescription className="mt-1">
            {analysisPending ? "正在等待读取结果。" : failure.message}
          </AlertDescription>
          <AlertAction>
            <Button variant="outline" size="sm" onClick={retryAnalysis}>
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        <>
          {analysisPending && (
            <div
              className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              正在读取电池文件；较大的文件可能需要约 10 秒。
            </div>
          )}
          <BatterySummary summary={summary} pending={analysisPending} />
          <CapacityTrajectory
            battery={
              summary
                ? {
                    name: summary.file_name,
                    sourceName,
                    rows,
                    baseline: summary.first_discharge_ah ?? null,
                    label: summary.label ?? null,
                  }
                : null
            }
            comparison={
              compareSummary
                ? {
                    name: compareSummary.file_name,
                    sourceName: compareSourceName,
                    rows: compareRows,
                    baseline: compareSummary.first_discharge_ah ?? null,
                    label: compareSummary.label ?? null,
                  }
                : null
            }
            comparisonPending={comparisonPending}
            comparisonError={comparisonError}
            pending={analysisPending || cyclesPending}
            error={cyclesFailure}
            unit={unit}
            window={windowMode}
            plotRows={currentPlotRows}
            comparisonPlotRows={comparisonPlotRows}
            selectedNumber={mode === "single" ? currentNumber : null}
            onUnitChange={setUnit}
            onWindowChange={setWindowMode}
            onZoomWindow={handleZoomWindow}
            onSelectCycle={selectCycleNumber}
            onPickComparison={() => setComparePickerOpen(true)}
            onClearComparison={() => setCompareId(null)}
            onRetry={retryAnalysis}
            onRetryComparison={retryComparison}
          />
          <CycleSampling
            batteryId={batteryId}
            rows={rows}
            eolLabel={summary?.label ?? null}
            mode={mode}
            currentIndex={currentIndex}
            referenceIndex={referenceIndex}
            current={currentSample}
            reference={referenceData}
            samplePending={samplePending}
            sampleError={sampleError}
            referencePending={referencePending}
            referenceError={referenceError}
            pending={analysisPending || cyclesPending}
            error={cyclesFailure}
            onModeChange={changeMode}
            onSelectIndex={selectIndex}
            onSelectReference={setReferenceIndex}
            onRetry={retryAnalysis}
            onRetrySample={() => void sample.refetch()}
          />
          <IncrementalCapacityPanel
            batteryId={batteryId}
            active={mode === "single"}
            currentIndex={currentIndex}
            referenceIndex={referenceIndex}
            currentNumber={currentNumber}
            referenceNumber={referenceNumber}
            phase={phase}
            onPhaseChange={setPhase}
            pending={analysisPending || cyclesPending}
            error={failure ?? cyclesFailure}
            onRetry={retryAnalysis}
          />
          <BatteryConditions metadata={summary?.metadata ?? null} pending={analysisPending} />
        </>
      )}

      {pickerOpen && (
        <Modal title="更换电池" onClose={() => setPickerOpen(false)} wide>
          <BatteryPicker
            variant="dialog"
            sources={sources.data?.items ?? []}
            activeBatteryId={batteryId}
            defaultSourceId={summary?.source_id ?? identity.data?.source_id}
            labels={labels}
            onSelect={(battery) => {
              setPickerOpen(false)
              onChangeBattery(battery)
            }}
          />
        </Modal>
      )}
      {comparePickerOpen && (
        <Modal title="选择对照电池" onClose={() => setComparePickerOpen(false)} wide>
          <BatteryPicker
            variant="dialog"
            sources={sources.data?.items ?? []}
            activeBatteryId={compareId ?? undefined}
            defaultSourceId={compareSummary?.source_id ?? summary?.source_id ?? identity.data?.source_id}
            excludeBatteryId={batteryId}
            labels={labels}
            onSelect={chooseComparison}
          />
        </Modal>
      )}
    </div>
  )
}
