import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, RotateCw, Search, Trash2 } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { api } from "../api/client"
import type { AnalysisRun } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, PageHeader, Pager, StateTag } from "../components/common"
import { Button } from "../components/ui/button"
import { Input } from "../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table"
import {
  kindLabel,
  kindOptions,
  progressPercent,
  progressText,
  rowSummary,
  stateLabel,
  stateOptions,
} from "../lib/analysis-run"
import { date } from "../lib/format"
import { useDebouncedValue } from "../lib/use-debounced-value"
import { cn } from "../lib/utils"

const PAGE_SIZE = 50

export default function AnalysisRunsPage() {
  const [search, setSearch] = useState("")
  const [kind, setKind] = useState("")
  const [state, setState] = useState("")
  const [page, setPage] = useState(1)
  const [deleteTarget, setDeleteTarget] = useState<AnalysisRun | null>(null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // The query waits for typing to settle so it does not refetch per keystroke.
  const debouncedSearch = useDebouncedValue(search)
  const meta = useQuery({
    queryKey: ["analysis-run-meta"],
    queryFn: ({ signal }) => api.analysisRunMeta(signal),
    staleTime: 5 * 60_000,
  })
  const query = useQuery({
    queryKey: ["analysis-runs", debouncedSearch, kind, state, page],
    queryFn: ({ signal }) =>
      api.analysisRuns(
        {
          q: debouncedSearch || undefined,
          kind: kind || undefined,
          state: state || undefined,
          page,
          page_size: PAGE_SIZE,
        },
        signal,
      ),
    placeholderData: keepPreviousData,
  })
  const rerun = useMutation({
    mutationFn: (id: string) => api.rerunAnalysisRun(id),
    onSuccess: (fresh) => {
      void queryClient.invalidateQueries({ queryKey: ["analysis-runs"] })
      navigate(`/analysis/runs/${encodeURIComponent(fresh.id)}`)
    },
  })
  const archive = useMutation({
    mutationFn: (id: string) => api.archiveAnalysisRun(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["analysis-runs"] })
      setDeleteTarget(null)
    },
  })
  const runs = query.data?.items ?? []
  const filtered = Boolean(search || kind || state)

  return (
    <div className="ui-root">
      <PageHeader
        title="分析记录"
        description="已保存的分析任务与结果：分析索引进度、电池域差异分析的完整结果都在这里，可查看、重新运行或删除。"
      />
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索分析记录"
            placeholder="搜索分析名称…"
            className="pl-8"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
          />
        </div>
        <NativeSelect
          aria-label="分析类型"
          className="w-full sm:w-36"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value)
            setPage(1)
          }}
        >
          {kindOptions(meta.data).map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="分析状态"
          className="w-full sm:w-36"
          value={state}
          onChange={(event) => {
            setState(event.target.value)
            setPage(1)
          }}
        >
          {stateOptions(meta.data).map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <span className="ml-auto text-xs text-muted-foreground">
          {query.data?.total.toLocaleString() ?? "—"} 项
        </span>
      </div>
      <ErrorNotice error={query.error ?? meta.error ?? rerun.error ?? archive.error} />
      {query.isPending ? (
        <Loading />
      ) : !runs.length ? (
        <Empty title={filtered ? "没有匹配的分析记录" : "暂无分析记录"}>
          {filtered ? (
            <p className="text-sm text-muted-foreground">换个关键词、类型或状态再试。</p>
          ) : (
            <div className="flex flex-col gap-2 text-sm text-muted-foreground">
              <p>
                分析记录来自两个地方：在「数据概览」建立分析索引会记录逐块电池的分析进度；在「电池域差异分析」开始分析会保存完整结果。
              </p>
              <p className="flex flex-wrap gap-3">
                <Link className="text-primary hover:underline" to="/data/overview">
                  前往数据概览
                </Link>
                <Link className="text-primary hover:underline" to="/analysis/domain-shift">
                  前往电池域差异分析
                </Link>
              </p>
            </div>
          )}
        </Empty>
      ) : (
        <>
          <div className="my-3 overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">类型</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">状态</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">进度</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">时间</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-right text-xs text-muted-foreground">
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((run) => {
                  const progress = progressText(run)
                  const percent = progressPercent(run)
                  const summary = rowSummary(run)
                  return (
                    <TableRow key={run.id}>
                      <TableCell className="max-w-[360px] px-4 py-3">
                        <Link
                          to={`/analysis/runs/${encodeURIComponent(run.id)}`}
                          className="font-medium hover:text-primary hover:underline"
                        >
                          {run.title}
                        </Link>
                        {summary && (
                          <div className="mt-0.5 text-xs text-muted-foreground" title={summary}>
                            {summary}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <span className="text-xs text-muted-foreground">
                          {kindLabel(meta.data, run.kind)}
                        </span>
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <StateTag state={run.state} />
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        {progress ? (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-sm tabular-nums">{progress}</span>
                            {percent !== null && (
                              <div
                                role="progressbar"
                                aria-label={`${run.title} 进度`}
                                aria-valuemin={0}
                                aria-valuemax={run.progress_total}
                                aria-valuenow={run.progress_done}
                                className="h-1 w-24 overflow-hidden rounded-full bg-muted"
                              >
                                <div
                                  className={cn(
                                    "h-full rounded-full",
                                    percent >= 100 ? "bg-success" : "bg-primary",
                                  )}
                                  style={{ width: `${percent}%` }}
                                />
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-sm text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3 whitespace-nowrap">{date(run.created_at)}</TableCell>
                      <TableCell className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <Button asChild variant="ghost" size="sm">
                            <Link to={`/analysis/runs/${encodeURIComponent(run.id)}`}>查看结果</Link>
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => rerun.mutate(run.id)}
                            disabled={rerun.isPending && rerun.variables === run.id}
                          >
                            <RotateCw aria-hidden="true" />
                            重新运行
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setDeleteTarget(run)}
                          >
                            <Trash2 aria-hidden="true" />
                            删除
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <Pager page={page} size={PAGE_SIZE} total={query.data?.total ?? 0} onChange={setPage} />
        </>
      )}
      {deleteTarget && (
        <Modal
          title="删除分析记录"
          onClose={() => {
            if (!archive.isPending) setDeleteTarget(null)
          }}
          footer={
            <>
              <Button variant="outline" disabled={archive.isPending} onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={archive.isPending}
                onClick={() => archive.mutate(deleteTarget.id)}
              >
                {archive.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                删除分析记录
              </Button>
            </>
          }
        >
          <p>
            确定删除“{deleteTarget.title}”吗？这条{kindLabel(meta.data, deleteTarget.kind)}记录（
            {stateLabel(meta.data, deleteTarget.state)}）将从列表移除，保存的结果不再保留。
          </p>
        </Modal>
      )}
    </div>
  )
}
