import { useQueries, useQuery } from "@tanstack/react-query"
import { Download, ExternalLink, Info } from "lucide-react"
import type { ReactNode } from "react"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import type { Experiment, ExperimentSummary } from "../api/types"
import { Empty, ErrorNotice, Loading, PageHeader } from "../components/common"
import { ComparisonScatter } from "../features/multi-model/comparison-scatter"
import { ComparisonSoh } from "../features/multi-model/comparison-soh"
import {
  type CommonBattery,
  type ComparedRun,
  commonBatteries,
  comparisonCsv,
  comparisonSummaries,
  rowsFromResult,
  winnerCounts,
} from "../features/multi-model/data"
import { ErrorHeatmap } from "../features/multi-model/error-heatmap"
import { cn } from "../lib/utils"

const colors = ["var(--chart-1)", "var(--chart-4)", "var(--chart-2)", "var(--chart-3)"]
type MetricKey = "mae" | "rmse" | "mape" | "accuracy15"

type Candidate = {
  summary: ExperimentSummary
  detail?: Experiment
  model: string
  dataset: string
  task: string
  compatibilityKey: string
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function nestedText(value: unknown, ...path: string[]): string | null {
  let current: unknown = value
  for (const key of path) current = record(current)?.[key]
  return typeof current === "string" && current.trim() ? current : null
}

function candidate(summary: ExperimentSummary, detail: Experiment | undefined): Candidate {
  const model = nestedText(detail?.config, "model", "type") ?? "未记录模型"
  const dataset = nestedText(detail?.config, "datafactory", "params", "dataset") ?? "未记录数据集"
  const task = nestedText(detail?.config, "task", "type") ?? "未记录任务"
  const split = detail?.split_sha256 || `${detail?.split_id ?? "unknown"}:v${detail?.split_version ?? "?"}`
  return { summary, detail, model, dataset, task, compatibilityKey: `${dataset}|${task}|${split}` }
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false })
}

function display(value: number | null, percent = false): string {
  if (value === null || !Number.isFinite(value)) return "—"
  return percent ? `${(value * 100).toFixed(2)}%` : value.toFixed(2)
}

function metricValue(item: ReturnType<typeof comparisonSummaries>[number], metric: MetricKey): number | null {
  return metric === "accuracy15" ? item.summary.accuracy15.value : item.summary[metric]
}

function metricLabel(metric: MetricKey): string {
  return { mae: "MAE", rmse: "RMSE", mape: "MAPE", accuracy15: "15%-ACC" }[metric]
}

function isPercent(metric: MetricKey): boolean {
  return metric === "mape" || metric === "accuracy15"
}

function saveComparison(runs: ComparedRun[], batteries: CommonBattery[]) {
  const blob = new Blob([comparisonCsv(runs, batteries)], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = "多模型共同测试集对比.csv"
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function MultiModelPage() {
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [metric, setMetric] = useState<MetricKey>("mape")
  const autoSelected = useRef(false)
  const candidatePrefix = useId().replaceAll(":", "")
  const experiments = useQuery({
    queryKey: ["experiments", "multi-model", "succeeded"],
    queryFn: ({ signal }) => api.experiments({ state: "succeeded", page_size: 100 }, signal),
  })
  const summaries = experiments.data?.items ?? []
  const detailQueries = useQueries({
    queries: summaries.map((item) => ({
      queryKey: ["experiment", item.id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.experiment(item.id, signal),
    })),
  })
  const candidates = useMemo(
    () => summaries.map((item, index) => candidate(item, detailQueries[index]?.data)),
    [detailQueries, summaries],
  )

  useEffect(() => {
    if (autoSelected.current || candidates.length < 2 || candidates.some((item) => !item.detail)) return
    autoSelected.current = true
    const groups = new Map<string, string[]>()
    for (const item of candidates) {
      const ids = groups.get(item.compatibilityKey) ?? []
      ids.push(item.summary.id)
      groups.set(item.compatibilityKey, ids)
    }
    const firstComparable = [...groups.values()].find((ids) => ids.length >= 2)
    if (firstComparable) setSelectedIds(firstComparable.slice(0, 2))
  }, [candidates])

  const selectedCandidates = selectedIds.flatMap((id) => {
    const item = candidates.find((candidateItem) => candidateItem.summary.id === id)
    return item ? [item] : []
  })
  const baseline = selectedCandidates[0]
  const resultQueries = useQueries({
    queries: selectedIds.map((id) => ({
      queryKey: ["result", id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.results(id, signal),
    })),
  })
  const runs = useMemo<ComparedRun[]>(
    () =>
      selectedCandidates.flatMap((item, index) => {
        const result = resultQueries[index]?.data
        if (!result?.available) return []
        return [
          {
            id: item.summary.id,
            name: `${item.model} · ${item.summary.name}`,
            model: item.model,
            color: colors[index],
            rows: rowsFromResult(result),
          },
        ]
      }),
    [resultQueries, selectedCandidates],
  )
  const batteries = useMemo(() => commonBatteries(runs), [runs])
  const compared = useMemo(() => comparisonSummaries(runs, batteries), [runs, batteries])
  const wins = useMemo(() => winnerCounts(runs, batteries), [runs, batteries])
  const curveFiles = useMemo(() => batteries.map((battery) => battery.fileName).slice(0, 200), [batteries])
  const curves = useQuery({
    queryKey: ["multi-model-soh-curves", baseline?.dataset, curveFiles],
    queryFn: () =>
      api.sohCurves({ dataset_name: baseline?.dataset ?? "", file_names: curveFiles, max_points: 300 }),
    enabled: runs.length >= 2 && curveFiles.length > 0 && Boolean(baseline?.dataset),
  })

  const detailsPending = summaries.length > 0 && detailQueries.some((query) => query.isPending)
  const resultsPending = selectedIds.length >= 2 && resultQueries.some((query) => query.isPending)
  const requestError =
    experiments.error ??
    detailQueries.find((query) => query.error)?.error ??
    resultQueries.find((query) => query.error)?.error
  const selectedResultsReady = selectedIds.length >= 2 && resultQueries.every((query) => query.isSuccess)
  const missingResults = selectedResultsReady && runs.length !== selectedIds.length
  const totalComparableRows = runs.length ? Math.max(...runs.map((run) => run.rows.length)) : 0
  const omitted = Math.max(0, totalComparableRows - batteries.length)
  const bestByMetric = (key: MetricKey) => {
    const values = compared.flatMap((item) => {
      const value = metricValue(item, key)
      return value === null ? [] : [{ id: item.run.id, value }]
    })
    if (!values.length) return ""
    const best =
      key === "accuracy15"
        ? Math.max(...values.map((item) => item.value))
        : Math.min(...values.map((item) => item.value))
    return values.find((item) => Math.abs(item.value - best) <= 1e-12)?.id ?? ""
  }
  const chartMaximum = Math.max(1e-12, ...compared.map((item) => metricValue(item, metric) ?? 0))
  const bestMap = {
    mae: bestByMetric("mae"),
    rmse: bestByMetric("rmse"),
    mape: bestByMetric("mape"),
    accuracy15: bestByMetric("accuracy15"),
  }
  const bestMape = compared.find((item) => item.run.id === bestMap.mape)
  const baselineMape = compared[0]?.summary.mape
  const improvement =
    baselineMape !== null && baselineMape !== undefined && bestMape?.summary.mape !== null
      ? baselineMape - (bestMape?.summary.mape ?? baselineMape)
      : null

  function toggleExperiment(item: Candidate, checked: boolean) {
    setSelectedIds((current) => {
      if (!checked) return current.filter((id) => id !== item.summary.id)
      if (current.includes(item.summary.id) || current.length >= 4) return current
      return [...current, item.summary.id]
    })
  }

  return (
    <div className="ui-root">
      <PageHeader
        title="多模型结果对比"
        description="选择2～4个使用相同数据集的已完成实验，比较共同测试电池上的预测结果。"
      />
      <ErrorNotice error={requestError} />

      <div className="flex flex-col gap-7">
        <section aria-labelledby="mm-select-title" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="mm-select-title" className="text-base font-semibold">
                选择可比实验
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                第一个实验作为基准；数据集、任务或训练配置不同的实验不能同时选择。
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link to="/experiments">
                <ExternalLink aria-hidden="true" />
                前往实验模块
              </Link>
            </Button>
          </div>
          {experiments.isPending || detailsPending ? (
            <Loading label="正在读取已完成实验配置" />
          ) : !candidates.length ? (
            <Empty title="暂无已完成实验">
              <p className="text-sm text-muted-foreground">请先在“实验”模块完成至少两个可比实验。</p>
            </Empty>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {candidates.map((item) => {
                const selected = selectedIds.includes(item.summary.id)
                const incompatible = Boolean(baseline && item.compatibilityKey !== baseline.compatibilityKey)
                const disabled = !selected && (incompatible || selectedIds.length >= 4 || !item.detail)
                return (
                  <label
                    htmlFor={`${candidatePrefix}-${item.summary.id}`}
                    className={cn(
                      "relative flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 pr-16 transition-colors",
                      selected && "border-primary/50 bg-primary/5",
                      !selected && !disabled && "hover:border-primary/40",
                      disabled && "cursor-not-allowed opacity-55",
                    )}
                    key={item.summary.id}
                    title={incompatible ? "与基准实验的数据集、任务或训练配置不一致" : undefined}
                  >
                    <Checkbox
                      id={`${candidatePrefix}-${item.summary.id}`}
                      className="mt-0.5"
                      checked={selected}
                      disabled={disabled}
                      onChange={(event) => toggleExperiment(item, event.target.checked)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <strong className="text-sm break-words">{item.summary.name}</strong>
                      <small className="truncate text-xs text-muted-foreground">
                        {item.model} · {item.dataset}
                      </small>
                      <small className="truncate text-xs text-muted-foreground">
                        {item.detail
                          ? `划分 v${item.detail.split_version ?? "—"} · ${formatTime(item.summary.created_at)}`
                          : "正在读取配置"}
                      </small>
                    </span>
                    <span className="absolute top-3 right-3 flex gap-1">
                      {selectedIds[0] === item.summary.id && (
                        <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">
                          基准
                        </Badge>
                      )}
                      {incompatible && (
                        <Badge variant="outline" className="bg-muted text-muted-foreground">
                          不可比
                        </Badge>
                      )}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
          {candidates.length > 0 && (
            <p className="text-xs text-muted-foreground">已选择 {selectedIds.length} / 4 个实验。</p>
          )}
        </section>

        {selectedIds.length < 2 ? (
          candidates.length === 0 ? null : (
            <Empty title={candidates.length < 2 ? "暂无可比实验" : "请选择至少两个可比实验"}>
              <p className="text-sm text-muted-foreground">
                {candidates.length < 2
                  ? `比较需要两个可比实验；当前只有 ${candidates.length} 个。`
                  : "系统默认尝试选择最近的一组可比实验，也可以手动调整。"}
              </p>
            </Empty>
          )
        ) : resultsPending ? (
          <Loading label="正在读取多个实验的预测结果" />
        ) : missingResults ? (
          <Empty title="部分实验没有可用预测结果">
            <p className="text-sm text-muted-foreground">
              请确认所选实验的 best_result.json 均包含测试集预测记录。
            </p>
          </Empty>
        ) : !batteries.length ? (
          <Empty title="没有可用于公平比较的共同测试电池">
            <p className="text-sm text-muted-foreground">所选实验没有共同且真实标签一致的测试记录。</p>
          </Empty>
        ) : (
          <>
            <section aria-labelledby="mm-info-title" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="mm-info-title" className="text-base font-semibold">
                    实验与模型信息
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    本次比较统一使用 {batteries.length} 块共同测试电池。
                  </p>
                </div>
                <Button variant="outline" onClick={() => saveComparison(runs, batteries)}>
                  <Download aria-hidden="true" />
                  下载对比CSV
                </Button>
              </div>
              {omitted > 0 && (
                <Alert className="bg-card">
                  <Info aria-hidden="true" />
                  <AlertDescription>
                    为保证公平比较，已排除 {omitted} 条非共同、缺失预测或真实标签不一致的记录。
                  </AlertDescription>
                </Alert>
              )}
              <div className="overflow-hidden rounded-lg border border-border">
                <Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 w-36 bg-muted/40 px-4 text-xs text-muted-foreground">
                        项目
                      </TableHead>
                      {selectedCandidates.map((item, index) => (
                        <TableHead
                          key={item.summary.id}
                          className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground"
                        >
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="inline-block size-2.5 rounded-full"
                              style={{ background: colors[index] }}
                              aria-hidden="true"
                            />
                            {item.model}
                          </span>
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableHead
                        scope="row"
                        className="bg-muted/30 px-4 py-2.5 text-xs font-normal text-muted-foreground"
                      >
                        实验
                      </TableHead>
                      {selectedCandidates.map((item) => (
                        <TableCell key={item.summary.id} className="px-4 py-2.5">
                          <Link to={`/experiments/${item.summary.id}`} className="hover:text-primary">
                            {item.summary.name}
                          </Link>
                        </TableCell>
                      ))}
                    </TableRow>
                    <TableRow>
                      <TableHead
                        scope="row"
                        className="bg-muted/30 px-4 py-2.5 text-xs font-normal text-muted-foreground"
                      >
                        数据集
                      </TableHead>
                      {selectedCandidates.map((item) => (
                        <TableCell key={item.summary.id} className="px-4 py-2.5">
                          {item.dataset}
                        </TableCell>
                      ))}
                    </TableRow>
                    <TableRow>
                      <TableHead
                        scope="row"
                        className="bg-muted/30 px-4 py-2.5 text-xs font-normal text-muted-foreground"
                      >
                        训练 / 验证 / 测试
                      </TableHead>
                      {selectedCandidates.map((item) => (
                        <TableCell key={item.summary.id} className="px-4 py-2.5 tabular-nums">
                          {item.detail?.split_counts.train ?? 0} / {item.detail?.split_counts.val ?? 0} /{" "}
                          {item.detail?.split_counts.test ?? 0}
                        </TableCell>
                      ))}
                    </TableRow>
                    <TableRow>
                      <TableHead
                        scope="row"
                        className="bg-muted/30 px-4 py-2.5 text-xs font-normal text-muted-foreground"
                      >
                        划分版本
                      </TableHead>
                      {selectedCandidates.map((item) => (
                        <TableCell key={item.summary.id} className="px-4 py-2.5">
                          v{item.detail?.split_version ?? "—"}
                        </TableCell>
                      ))}
                    </TableRow>
                    <TableRow>
                      <TableHead
                        scope="row"
                        className="bg-muted/30 px-4 py-2.5 text-xs font-normal text-muted-foreground"
                      >
                        最佳轮次
                      </TableHead>
                      {resultQueries.map((query, index) => (
                        <TableCell key={selectedIds[index]} className="px-4 py-2.5 tabular-nums">
                          {query.data?.best_epoch ?? "—"}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </section>

            <section aria-labelledby="mm-metrics-title" className="flex flex-col gap-3">
              <div>
                <h2 id="mm-metrics-title" className="text-base font-semibold">
                  核心指标对比
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  所有指标均由共同测试电池重新计算，绿色表示当前最优结果。
                </p>
              </div>
              <div className="overflow-hidden rounded-lg border border-border">
                <Table className="min-w-[720px]">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {["模型与实验", "MAE ↓", "RMSE ↓", "MAPE ↓", "15%-ACC ↑", "单电池最优"].map((label) => (
                        <TableHead key={label} className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                          {label}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {compared.map((item) => (
                      <TableRow key={item.run.id}>
                        <TableHead scope="row" className="px-4 py-2.5 font-normal">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="inline-block size-2.5 rounded-full"
                              style={{ background: item.run.color }}
                              aria-hidden="true"
                            />
                            {item.run.name}
                          </span>
                        </TableHead>
                        <BestCell best={bestMap.mae === item.run.id}>{display(item.summary.mae)}</BestCell>
                        <BestCell best={bestMap.rmse === item.run.id}>{display(item.summary.rmse)}</BestCell>
                        <BestCell best={bestMap.mape === item.run.id}>
                          {display(item.summary.mape, true)}
                        </BestCell>
                        <BestCell best={bestMap.accuracy15 === item.run.id}>
                          {display(item.summary.accuracy15.value, true)}
                        </BestCell>
                        <TableCell className="px-4 py-2.5 text-right tabular-nums">
                          {wins[item.run.id]} 块
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <fieldset className="mb-4 flex flex-wrap gap-2" aria-label="选择柱状图指标">
                  {(["mae", "rmse", "mape", "accuracy15"] as MetricKey[]).map((key) => (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={metric === key}
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                        metric === key
                          ? "border-primary/40 bg-primary/10 font-medium text-primary"
                          : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                      onClick={() => setMetric(key)}
                    >
                      {metricLabel(key)}
                    </button>
                  ))}
                </fieldset>
                <div className="flex flex-col gap-2.5">
                  {compared.map((item) => {
                    const value = metricValue(item, metric) ?? 0
                    return (
                      <div
                        className="grid grid-cols-[minmax(70px,130px)_minmax(0,1fr)_72px] items-center gap-3"
                        key={item.run.id}
                      >
                        <span className="truncate text-xs" title={item.run.name}>
                          {item.run.model}
                        </span>
                        <div className="h-4 overflow-hidden rounded-sm bg-muted">
                          <div
                            className="h-full rounded-sm"
                            style={{
                              width: `${Math.max(2, (value / chartMaximum) * 100)}%`,
                              background: item.run.color,
                            }}
                          />
                        </div>
                        <strong className="text-right text-xs font-medium tabular-nums">
                          {display(value, isPercent(metric))}
                        </strong>
                      </div>
                    )
                  })}
                </div>
              </div>
            </section>

            {bestMape && (
              <section
                className="rounded-lg border border-success/30 bg-success/10 p-4"
                aria-label="自动比较结论"
              >
                <strong className="text-sm font-semibold text-success">比较结论</strong>
                <p className="mt-1.5 text-sm">
                  {bestMape.run.name} 在共同测试集上的MAPE最低，为 {display(bestMape.summary.mape, true)}
                  {improvement !== null && improvement > 1e-12
                    ? `，比基准实验降低 ${(improvement * 100).toFixed(2)} 个百分点`
                    : ""}
                  ；其15%误差范围内电池为 {bestMape.summary.accuracy15.passed} /{" "}
                  {bestMape.summary.accuracy15.total}。
                </p>
              </section>
            )}

            <section aria-labelledby="mm-scatter-title" className="flex flex-col gap-3">
              <h2 id="mm-scatter-title" className="text-base font-semibold">
                预测值与真实值
              </h2>
              <div className="rounded-lg border border-border bg-card p-4">
                <ComparisonScatter runs={runs} batteries={batteries} />
              </div>
            </section>

            <section aria-labelledby="mm-error-title" className="flex flex-col gap-3">
              <div>
                <h2 id="mm-error-title" className="text-base font-semibold">
                  逐电池预测误差详细数据
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  逐项比较每块共同测试电池的真实EOL、模型预测值和相对误差。
                </p>
              </div>
              <ErrorHeatmap runs={runs} batteries={batteries} />
            </section>

            <section aria-labelledby="mm-soh-title" className="flex flex-col gap-3">
              <div>
                <h2 id="mm-soh-title" className="text-base font-semibold">
                  真实SOH退化曲线与多模型EOL预测
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  真实曲线只绘制一次；颜色区分电池，形状区分模型预测，菱形表示真实EOL。
                </p>
              </div>
              {curves.isPending ? (
                <Loading label="正在读取共同测试电池真实循环数据" />
              ) : curves.error ? (
                <ErrorNotice error={curves.error} />
              ) : curves.data?.items.length ? (
                <ComparisonSoh
                  key={selectedIds.join("|")}
                  curves={curves.data.items}
                  batteries={batteries}
                  runs={runs}
                />
              ) : (
                <Empty title="暂无可用的真实SOH曲线">
                  <p className="text-sm text-muted-foreground">
                    {curves.data?.warnings.join("；") ?? "没有匹配到共同测试集的原始电池文件。"}
                  </p>
                </Empty>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}

function BestCell({ best, children }: { best: boolean; children: ReactNode }) {
  return (
    <TableCell
      className={cn(
        "px-4 py-2.5 text-right tabular-nums",
        best && "bg-success/10 font-semibold text-success",
      )}
    >
      {children}
      {best && <span className="sr-only">最优</span>}
    </TableCell>
  )
}
