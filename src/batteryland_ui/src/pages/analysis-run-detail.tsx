import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Loader2, RotateCw, Trash2 } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "../api/client"
import type { AnalysisRunDetail } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, StateTag } from "../components/common"
import { ModelEmbeddingResults } from "../features/domain-shift/model-embedding"
import { PhysicalOverview, PhysicalShift, PhysicalSpace } from "../features/domain-shift/physical-results"
import {
  indexCoverage,
  kindLabel,
  parameterRows,
  stateLabel,
  storedAnalysis,
  storedFeatureSpace,
} from "../lib/analysis-run"
import { date } from "../lib/format"

type ResultTab = "overview" | "space" | "shift"

export default function AnalysisRunDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const meta = useQuery({
    queryKey: ["analysis-run-meta"],
    queryFn: ({ signal }) => api.analysisRunMeta(signal),
    staleTime: 5 * 60_000,
  })
  const run = useQuery({
    queryKey: ["analysis-run", id],
    queryFn: ({ signal }) => api.analysisRun(id ?? "", signal),
    enabled: Boolean(id),
  })
  const rerun = useMutation({
    mutationFn: () => api.rerunAnalysisRun(id ?? ""),
    onSuccess: (fresh) => {
      void queryClient.invalidateQueries({ queryKey: ["analysis-runs"] })
      navigate(`/analysis/runs/${encodeURIComponent(fresh.id)}`)
    },
  })
  const archive = useMutation({
    mutationFn: () => api.archiveAnalysisRun(id ?? ""),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["analysis-runs"] })
      navigate("/analysis/runs")
    },
  })

  if (!id) {
    return <MissingRun message="链接里没有分析记录的编号。" />
  }
  if (run.isPending) return <Loading />
  if (run.error || !run.data || run.data.archived_at) {
    return (
      <MissingRun
        message={
          run.error
            ? `读取这条分析记录失败：${run.error instanceof Error ? run.error.message : String(run.error)}`
            : "这条分析记录已被删除（归档），或链接不正确。"
        }
      />
    )
  }
  const detail = run.data
  const failedLike = detail.state === "failed" || detail.state === "cancelled"

  return (
    <div className="ui-root">
      <Link
        to="/analysis/runs"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        返回分析记录
      </Link>
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-foreground">
            {detail.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{kindLabel(meta.data, detail.kind)}</span>
            <StateTag state={detail.state} />
            <span>创建 {date(detail.created_at)}</span>
            {detail.started_at && <span>开始 {date(detail.started_at)}</span>}
            {detail.finished_at && <span>结束 {date(detail.finished_at)}</span>}
          </div>
          {detail.summary && <p className="mt-2 text-sm text-muted-foreground">{detail.summary}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button onClick={() => rerun.mutate()} disabled={rerun.isPending}>
            <RotateCw aria-hidden="true" />
            重新运行
          </Button>
          <Button variant="outline" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden="true" />
            删除
          </Button>
        </div>
      </header>
      <ErrorNotice error={rerun.error ?? archive.error} />
      {failedLike && detail.error && (
        <Alert variant="destructive" className="my-3">
          <AlertDescription className="text-current">{detail.error}</AlertDescription>
        </Alert>
      )}
      <RunBody detail={detail} />

      {confirmDelete && (
        <Modal
          title="删除分析记录"
          onClose={() => {
            if (!archive.isPending) setConfirmDelete(false)
          }}
          footer={
            <>
              <Button variant="outline" disabled={archive.isPending} onClick={() => setConfirmDelete(false)}>
                取消
              </Button>
              <Button variant="destructive" disabled={archive.isPending} onClick={() => archive.mutate()}>
                {archive.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                删除分析记录
              </Button>
            </>
          }
        >
          <p>
            确定删除“{detail.title}”吗？这条{kindLabel(meta.data, detail.kind)}记录（
            {stateLabel(meta.data, detail.state)}）将从列表移除，保存的结果不再保留。
          </p>
        </Modal>
      )}
    </div>
  )
}

function MissingRun({ message }: { message: string }) {
  return (
    <div className="ui-root">
      <Empty title="找不到这条分析记录">
        <div className="flex flex-col gap-3 text-sm text-muted-foreground">
          <p>{message}</p>
          <p>
            <Link className="text-primary hover:underline" to="/analysis/runs">
              返回分析记录列表
            </Link>
          </p>
        </div>
      </Empty>
    </div>
  )
}

function RunBody({ detail }: { detail: AnalysisRunDetail }) {
  const rows = parameterRows(detail)
  return (
    <>
      <section aria-label="分析参数" className="rounded-lg border border-border bg-card px-4 py-3">
        <h2 className="mb-2 text-sm font-semibold">分析参数</h2>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((row) => (
            <div key={row.label} className="flex min-w-0 items-baseline gap-2">
              <dt className="shrink-0 text-xs text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 break-words">{row.value}</dd>
            </div>
          ))}
          {!rows.length && <p className="text-sm text-muted-foreground">这条记录没有保存参数。</p>}
        </dl>
      </section>
      <section aria-label="分析结果" className="mt-5">
        <h2 className="mb-3 text-sm font-semibold">分析结果</h2>
        {detail.kind === "battery_index" ? (
          <IndexResult detail={detail} />
        ) : (
          <DomainShiftResult detail={detail} />
        )}
      </section>
    </>
  )
}

function IndexResult({ detail }: { detail: AnalysisRunDetail }) {
  const coverage = indexCoverage(detail.result)
  if (!detail.result) {
    return <Empty title="分析尚未完成">结果会在完成后出现在这里。</Empty>
  }
  if (!coverage) {
    return <Empty title="这条记录没有保存覆盖统计">可能是一次没有产出的运行。</Empty>
  }
  const { coverage: counts, sources } = coverage
  const failedCounts = [
    { label: "已分析", value: counts.analyzed },
    { label: "读取失败", value: counts.failed },
    { label: "待处理", value: counts.pending },
    { label: "电池总数", value: counts.total },
  ]
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {failedCounts.map((item) => (
          <div key={item.label} className="min-w-0 rounded-lg border border-border bg-card px-3.5 py-3">
            <span className="block text-xs text-muted-foreground">{item.label}</span>
            <strong className="mt-1 block text-lg font-semibold tabular-nums">
              {item.value.toLocaleString()}
            </strong>
          </div>
        ))}
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="min-w-[560px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["数据源", "总数", "已分析", "失败", "待处理"].map((label, index) => (
                <TableHead
                  key={label}
                  className={`h-9 bg-muted/40 px-3 text-xs text-muted-foreground ${index > 0 ? "text-right" : ""}`}
                >
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sources.map((source) => (
              <TableRow key={source.source_id}>
                <TableCell className="px-3 py-2">{source.name}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{source.total}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{source.analyzed}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{source.failed}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{source.pending}</TableCell>
              </TableRow>
            ))}
            {!sources.length && (
              <TableRow>
                <TableCell className="px-3 py-3 text-sm text-muted-foreground" colSpan={5}>
                  这次分析没有按数据源拆分统计。
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        分析索引持续更新，最新覆盖情况见
        <Link className="mx-1 text-primary hover:underline" to="/data/overview">
          数据概览
        </Link>
        。
      </p>
    </div>
  )
}

function DomainShiftResult({ detail }: { detail: AnalysisRunDetail }) {
  const analysis = storedAnalysis(detail.result)
  const space = storedFeatureSpace(detail.result)
  if (!analysis) {
    return <Empty title="分析尚未完成">结果会在完成后出现在这里。</Empty>
  }
  if (space === "model") {
    return <ModelEmbeddingResults result={analysis} />
  }
  const tabs: [ResultTab, string][] = [
    ["overview", "数据概览"],
    ["space", "特征空间"],
    ["shift", "特征差异"],
  ]
  return (
    <div className="flex flex-col gap-3">
      <Tabs defaultValue="overview">
        <TabsList variant="line" aria-label="保存的分析结果" className="mb-3">
          {tabs.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <PhysicalOverview result={analysis} />
        </TabsContent>
        <TabsContent value="space">
          <PhysicalSpace result={analysis} />
        </TabsContent>
        <TabsContent value="shift">
          <PhysicalShift result={analysis} />
        </TabsContent>
      </Tabs>
      <p className="text-xs text-muted-foreground">
        分析记录保存了汇总、特征空间和特征差异结果；单特征分布图不随记录保存，需要时可在
        <Link className="mx-1 text-primary hover:underline" to="/analysis/domain-shift">
          电池域差异分析
        </Link>
        重新分析查看。
      </p>
    </div>
  )
}
