import { useQuery } from "@tanstack/react-query"
import { ChevronDown, Download, ExternalLink } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import type { Result } from "../api/types"
import { Empty, ErrorNotice, Loading, PageHeader, Pager, StateTag } from "../components/common"
import {
  absoluteError,
  type Prediction,
  predictionCsv,
  relativeError,
  summarize,
} from "../features/single-model/data"
import { PredictionScatter } from "../features/single-model/prediction-scatter"
import { SohCurveGrid } from "../features/single-model/soh-curve-grid"
import { cn } from "../lib/utils"

type RowFilter = "all" | "failed" | "missing"
const PREDICTION_PAGE_SIZE = 100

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

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function rowsFromResult(result: Result | undefined): Prediction[] {
  return (result?.predictions ?? []).map((item) => ({
    id: item.battery_id.startsWith("unresolved:") ? item.file_name : item.battery_id,
    fileName: item.file_name,
    prediction: finite(item.prediction),
    target: finite(item.target),
    lower: null,
    upper: null,
    granularity: item.granularity,
  }))
}

function display(value: number | null, percent = false): string {
  if (value === null || !Number.isFinite(value)) return "—"
  return percent ? `${(value * 100).toFixed(2)}%` : value.toFixed(2)
}

function targetName(task: string | null): string {
  if (!task) return "未记录"
  return task.toLowerCase().includes("batterylife") ? "电池寿命（EOL）" : task
}

function granularityName(granularity: string): string {
  const labels: Record<string, string> = {
    mean_by_battery: "每电池均值",
    mean_by_cell: "每电池均值",
    mean_by_cycle: "每循环均值",
  }
  return labels[granularity] ?? granularity
}

function formatTime(value: string | undefined): string {
  if (!value) return "未记录"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false })
}

function saveText(name: string, content: string, type: string) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

function downloadCsv(name: string, rows: Prediction[]) {
  const safeName = name.replaceAll(/[\\/:*?"<>|]/g, "_") || "单模型预测"
  saveText(`${safeName}-预测结果.csv`, predictionCsv(rows), "text/csv;charset=utf-8")
}

export default function SingleModelPage() {
  const [experimentId, setExperimentId] = useState("")
  const [query, setQuery] = useState("")
  const [rowFilter, setRowFilter] = useState<RowFilter>("all")
  const [tablePage, setTablePage] = useState(1)

  const experiments = useQuery({
    queryKey: ["experiments", "single-model", "succeeded"],
    queryFn: ({ signal }) => api.experiments({ state: "succeeded", page_size: 100 }, signal),
  })

  useEffect(() => {
    if (!experimentId && experiments.data?.items.length) {
      setExperimentId(experiments.data.items[0].id)
    }
  }, [experimentId, experiments.data])

  const experiment = useQuery({
    queryKey: ["experiment", experimentId],
    queryFn: ({ signal }) => api.experiment(experimentId, signal),
    enabled: Boolean(experimentId),
  })
  const result = useQuery({
    queryKey: ["result", experimentId],
    queryFn: ({ signal }) => api.results(experimentId, signal),
    enabled: Boolean(experimentId),
  })

  const rows = useMemo(() => rowsFromResult(result.data), [result.data])
  const hasData = rows.length > 0
  const summary = useMemo(() => summarize(rows), [rows])
  const selected = experiments.data?.items.find((item) => item.id === experimentId)
  const model = nestedText(experiment.data?.config, "model", "type") ?? "未记录"
  const dataset = nestedText(experiment.data?.config, "datafactory", "params", "dataset") ?? "未记录"
  const predictionTarget = targetName(nestedText(experiment.data?.config, "task", "type"))
  const curveFiles = useMemo(
    () => Array.from(new Set(rows.map((row) => row.fileName).filter(Boolean))).slice(0, 200),
    [rows],
  )
  const sohAvailable = hasData && curveFiles.length > 0 && dataset !== "未记录"
  const sohCurves = useQuery({
    queryKey: ["single-model-soh-curves", experimentId, dataset, curveFiles],
    queryFn: () => api.sohCurves({ dataset_name: dataset, file_names: curveFiles, max_points: 300 }),
    enabled: sohAvailable,
  })

  const filteredRows = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (normalized && !`${row.id} ${row.fileName}`.toLowerCase().includes(normalized)) return false
      if (rowFilter === "failed") return (relativeError(row) ?? 0) > 0.15 + 1e-12
      if (rowFilter === "missing") return row.prediction === null || row.target === null
      return true
    })
  }, [query, rowFilter, rows])

  const loading =
    experiments.isPending ||
    (!experimentId && Boolean(experiments.data?.items.length)) ||
    (Boolean(experimentId) && (experiment.isPending || result.isPending))
  const noExperiments = !experiments.isPending && !experiments.data?.items.length
  const requestError = experiments.error ?? experiment.error ?? result.error

  function resetRows() {
    setQuery("")
    setRowFilter("all")
    setTablePage(1)
  }

  const tableRows = filteredRows.slice(
    (tablePage - 1) * PREDICTION_PAGE_SIZE,
    tablePage * PREDICTION_PAGE_SIZE,
  )

  return (
    <div className="ui-root">
      <PageHeader title="单模型预测" description="查看测试集预测、误差指标和 SOH 曲线。" />
      <ErrorNotice error={requestError} />

      {!noExperiments && (
        <section
          aria-labelledby="sp-experiment-title"
          className="mb-6 rounded-lg border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2 id="sp-experiment-title" className="text-base font-semibold">
              选择已完成实验
            </h2>
            <Button variant="outline" asChild>
              <Link to="/experiments">
                <ExternalLink aria-hidden="true" />
                前往实验模块
              </Link>
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <Field className="min-w-0 flex-1 sm:max-w-xl">
              <FieldLabel htmlFor="sp-experiment">已完成实验</FieldLabel>
              <NativeSelect
                id="sp-experiment"
                aria-label="已完成实验"
                className="w-full"
                value={experimentId}
                disabled={experiments.isPending || !experiments.data?.items.length}
                onChange={(event) => {
                  setExperimentId(event.target.value)
                  resetRows()
                }}
              >
                {!experiments.data?.items.length && (
                  <NativeSelectOption value="">暂无可用实验</NativeSelectOption>
                )}
                {experiments.data?.items.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {item.name} · {formatTime(item.created_at)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {selected && <StateTag state={selected.state} />}
            {experimentId && (
              <Button variant="outline" asChild>
                <Link to={`/experiments/${experimentId}`}>
                  <ExternalLink aria-hidden="true" />
                  查看实验详情
                </Link>
              </Button>
            )}
          </div>
        </section>
      )}

      {loading ? (
        <Loading label="正在加载实验预测结果" />
      ) : noExperiments ? (
        <Empty title="暂无已完成实验">
          <p className="text-sm text-muted-foreground">
            请先到“实验”模块新建实验、校验并提交训练；训练完成后会自动出现在这里。
          </p>
          <Button asChild>
            <Link to="/experiments/new">新建实验</Link>
          </Button>
        </Empty>
      ) : !result.data?.available ? (
        <Empty title="该实验没有可用结果">
          <p className="text-sm text-muted-foreground">
            {result.data?.reason ?? "实验已完成，但尚未收集到 best_result.json。"}
          </p>
        </Empty>
      ) : !hasData ? (
        <Empty title="该实验没有测试集预测记录">
          <p className="text-sm text-muted-foreground">
            实验结果中已有指标，但 best_result.json 没有提供 test_predictions 数据。
          </p>
        </Empty>
      ) : (
        <div className="flex flex-col gap-7">
          <section aria-labelledby="sp-model-title" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="sp-model-title" className="text-base font-semibold">
                实验与模型信息
              </h2>
              <Badge variant="outline" className="border-success/30 bg-success/10 text-success">
                真实实验结果
              </Badge>
            </div>
            <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 xl:grid-cols-4">
              <Meta label="实验" value={selected?.name ?? "未记录"} />
              <Meta label="模型" value={model} />
              <Meta label="数据集" value={dataset} />
              <Meta label="预测目标" value={predictionTarget} />
              <Meta
                label="训练 / 验证 / 测试"
                value={`${experiment.data?.split_counts.train ?? 0} / ${experiment.data?.split_counts.val ?? 0} / ${experiment.data?.split_counts.test ?? 0}`}
              />
              <Meta label="最佳轮次" value={String(result.data?.best_epoch ?? "未记录")} />
              <Meta label="配置版本" value={`v${experiment.data?.version ?? "—"}`} />
              <Meta label="创建时间" value={formatTime(selected?.created_at)} />
            </dl>
          </section>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7" aria-label="预测指标">
            <Stat label="预测记录" value={summary.predicted.toLocaleString()} />
            <Stat label="有效标签" value={summary.labelled.toLocaleString()} />
            <Stat label="MAE" value={display(summary.mae)} />
            <Stat label="RMSE" value={display(summary.rmse)} />
            <Stat label="MAPE" value={display(summary.mape, true)} />
            <Stat label="15%-ACC" value={display(summary.accuracy15.value, true)} />
            <Stat label="MSE" value={display(summary.mse)} />
          </section>

          <section aria-labelledby="sp-scatter-title" className="flex flex-col gap-3">
            <h2 id="sp-scatter-title" className="text-base font-semibold">
              预测值与真实值
            </h2>
            <div className="rounded-lg border border-border bg-card p-4">
              <PredictionScatter rows={rows} />
            </div>
          </section>

          <section aria-labelledby="sp-soh-title" className="flex flex-col gap-3">
            <h2 id="sp-soh-title" className="text-base font-semibold">
              测试电池真实 SOH 退化曲线与 EOL 预测
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              曲线来自该实验测试集电池的真实循环容量；SOH = 当前循环最大放电容量 ÷
              标称容量（缺失时使用首循环容量）。圆点表示模型预测的 SOH=0.80 寿命位置，菱形表示真实 EOL。
            </p>
            {sohAvailable && sohCurves.isPending ? (
              <Loading label="正在读取测试电池真实循环数据" />
            ) : sohCurves.error ? (
              <ErrorNotice error={sohCurves.error} />
            ) : sohCurves.data?.items.length ? (
              <SohCurveGrid key={experimentId} curves={sohCurves.data.items} rows={rows} />
            ) : (
              <Empty title="暂无可用的真实 SOH 曲线">
                <p className="text-sm text-muted-foreground">
                  {!sohAvailable
                    ? "实验配置中没有可用的数据集名称，无法读取原始循环数据。"
                    : (sohCurves.data?.warnings.join("；") ?? "没有匹配到该实验测试集的原始电池文件。")}
                </p>
              </Empty>
            )}
            {sohCurves.data?.warnings.length ? (
              <Collapsible>
                <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                  {sohCurves.data.warnings.length} 个测试文件未能生成曲线
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
                    {sohCurves.data.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </section>

          <section aria-labelledby="sp-table-title" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="sp-table-title" className="text-base font-semibold">
                  测试集预测明细
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  当前显示 {filteredRows.length.toLocaleString()} / {rows.length.toLocaleString()} 条
                </p>
              </div>
              <Button variant="outline" onClick={() => downloadCsv(selected?.name ?? "单模型预测", rows)}>
                <Download aria-hidden="true" />
                下载预测结果 CSV
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Field className="w-full sm:w-64">
                <FieldLabel htmlFor="sp-search">搜索电池</FieldLabel>
                <Input
                  id="sp-search"
                  value={query}
                  placeholder="电池编号或文件名"
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setTablePage(1)
                  }}
                />
              </Field>
              <Field className="w-full sm:w-52">
                <FieldLabel htmlFor="sp-filter">筛选</FieldLabel>
                <NativeSelect
                  id="sp-filter"
                  aria-label="筛选"
                  className="w-full"
                  value={rowFilter}
                  onChange={(event) => setRowFilter(event.target.value as RowFilter)}
                >
                  <NativeSelectOption value="all">全部记录</NativeSelectOption>
                  <NativeSelectOption value="failed">相对误差超过 15%</NativeSelectOption>
                  <NativeSelectOption value="missing">缺少预测值或真实值</NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    {[
                      "电池编号",
                      "文件名",
                      "粒度",
                      "真实值（循环次数）",
                      "预测值（循环次数）",
                      "绝对误差（循环次数）",
                      "相对误差",
                    ].map((label) => (
                      <TableHead key={label} className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        {label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tableRows.map((row) => {
                    const relative = relativeError(row)
                    const failed = relative !== null && relative > 0.15 + 1e-12
                    return (
                      <TableRow key={`${row.id}-${row.fileName}`}>
                        <TableHead scope="row" className="px-4 py-3 font-normal">
                          {row.id}
                        </TableHead>
                        <TableCell className="px-4 py-3 text-muted-foreground">{row.fileName}</TableCell>
                        <TableCell className="px-4 py-3 text-muted-foreground">
                          {granularityName(row.granularity)}
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right tabular-nums">
                          {row.target === null ? "暂无" : display(row.target)}
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right tabular-nums">
                          {row.prediction === null ? "暂无" : display(row.prediction)}
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right tabular-nums">
                          {display(absoluteError(row))}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "px-4 py-3 text-right tabular-nums",
                            failed && "font-medium text-warning",
                          )}
                        >
                          {display(relative, true)}
                          {failed && <span className="ml-1 text-[11px] font-normal">超过15%</span>}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
            {!filteredRows.length ? (
              <p className="py-6 text-center text-sm text-muted-foreground">没有符合当前筛选条件的记录。</p>
            ) : (
              <Pager
                page={tablePage}
                size={PREDICTION_PAGE_SIZE}
                total={filteredRows.length}
                onChange={setTablePage}
              />
            )}
          </section>

          {result.data.warnings.length > 0 && (
            <ul className="flex list-disc flex-col gap-1 rounded-lg border border-warning/30 bg-warning/10 py-3 pr-4 pl-8 text-xs text-warning">
              {result.data.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-[13px] font-medium break-words">{value}</dd>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-4 py-3">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-1 block text-xl font-semibold tabular-nums">{value}</strong>
    </div>
  )
}
