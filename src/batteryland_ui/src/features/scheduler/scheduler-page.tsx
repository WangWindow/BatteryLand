import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Info, Loader2, RefreshCw } from "lucide-react"
import { useMemo, useState } from "react"
import { api } from "@/api/client"
import type { Job, NodeResources } from "@/api/types"
import { Empty, ErrorNotice, Loading, StatCard } from "@/components/common"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { PageHeader, PageShell, Section } from "@/components/layout"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { queueCounts } from "@/lib/queue"
import { cn } from "@/lib/utils"
import { JobRow } from "./job-row"
import {
  autoRefreshJob,
  type ClearCategory,
  clearCategories,
  jobRank,
  runningStates,
  timestamp,
} from "./model"
import { NodeCard } from "./node-card"

export default function SchedulerPage() {
  const client = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const [stopTarget, setStopTarget] = useState<Job | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Job | null>(null)
  const [clearTarget, setClearTarget] = useState<ClearCategory | null>(null)
  const [clearNote, setClearNote] = useState<string | null>(null)
  const jobs = useQuery({
    queryKey: qk.schedulerJobs(),
    queryFn: ({ signal }) => api.schedulerJobs(signal),
    refetchInterval: (query) =>
      Array.isArray(query.state.data) && query.state.data.some(autoRefreshJob) ? 5000 : false,
  })
  // A malformed payload must not white-screen the page; render the empty state instead.
  const jobRows: Job[] = Array.isArray(jobs.data) ? jobs.data : []
  const autoRefresh = jobRows.some(autoRefreshJob)
  const resources = useQuery({
    queryKey: qk.resources(),
    queryFn: ({ signal }) => api.resources(signal),
    refetchInterval: autoRefresh ? 5000 : false,
  })
  const status = useQuery({
    queryKey: qk.schedulerStatus(),
    queryFn: ({ signal }) => api.scheduler(signal),
    refetchInterval: autoRefresh ? 5000 : false,
  })

  async function invalidateScheduler() {
    await Promise.all([
      invalidateQueries(client, qk.schedulerJobs()),
      invalidateQueries(client, qk.schedulerStatus()),
      invalidateQueries(client, qk.resources()),
      invalidateQueries(client, qk.batteryAnalysisIndex()),
    ])
  }

  const stop = useMutation({
    mutationFn: (id: string) => api.stop(id),
    onSuccess: () => {
      setStopTarget(null)
      void invalidateScheduler()
      void invalidateQueries(client, qk.experimentsPrefix())
    },
  })
  const pause = useMutation({
    mutationFn: (id: string) => api.pauseAnalysisIndexJob(id),
    onSuccess: () => void invalidateScheduler(),
  })
  const resume = useMutation({
    mutationFn: (id: string) => api.resumeAnalysisIndexJob(id),
    onSuccess: () => void invalidateScheduler(),
  })
  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelAnalysisIndexJob(id),
    onSuccess: () => {
      setCancelTarget(null)
      void invalidateScheduler()
    },
  })
  const clear = useMutation({
    mutationFn: (category: ClearCategory) => api.clearJobs(category),
    onSuccess: (result) => {
      setClearTarget(null)
      setClearNote(
        result.total
          ? `已清理 ${result.total} 个任务：训练 ${result.train} 个，分析索引 ${result.analysis_index} 个。`
          : "队列中没有这一类任务。",
      )
      void invalidateScheduler()
    },
  })

  async function refresh() {
    setRefreshing(true)
    try {
      await Promise.all([jobs.refetch(), resources.refetch(), status.refetch()])
    } finally {
      setRefreshing(false)
    }
  }

  const rows = useMemo(() => {
    return [...jobRows].sort((left, right) => {
      const rank = jobRank(left) - jobRank(right)
      if (rank !== 0) return rank
      if (jobRank(left) === 2) {
        return (
          timestamp(right.finished_at ?? right.created_at) - timestamp(left.finished_at ?? left.created_at)
        )
      }
      return timestamp(left.created_at) - timestamp(right.created_at)
    })
  }, [jobRows])
  const waitingCount = rows.filter((job) => job.state === "queued").length
  const activeCount = rows.filter((job) => runningStates.has(job.state)).length
  const counts = queueCounts(rows)
  const nodes: NodeResources[] = Array.isArray(resources.data) ? resources.data : []
  const gpuTotals = nodes.reduce(
    (total, node) => {
      for (const gpu of node.resources.gpus ?? []) {
        total.used += gpu.slots_used ?? 0
        total.total += gpu.slots_total ?? 0
      }
      return total
    },
    { used: 0, total: 0 },
  )
  const schedulerNote =
    status.data?.reason ?? (status.data?.enabled === false ? "调度器未运行，排队的任务不会自动开始。" : null)

  return (
    <PageShell>
      <PageHeader
        title="调度与资源"
        description="训练与分析索引共用一个队列。"
        actions={
          <Button variant="outline" disabled={refreshing} onClick={() => void refresh()}>
            {refreshing ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            立即刷新
          </Button>
        }
      />
      <ErrorNotice error={jobs.error ?? resources.error ?? status.error} />
      {jobs.isPending || resources.isPending || status.isPending ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard
              label="调度器"
              value={status.data ? (status.data.enabled ? "运行中" : "未启动") : "—"}
            />
            <StatCard label="计算节点" value={resources.data ? `${nodes.length} 个` : "—"} />
            <StatCard label="等待任务" value={jobRows.length ? waitingCount : "—"} />
            <StatCard label="进行中" value={jobRows.length ? activeCount : "—"} />
          </div>
          {schedulerNote && (
            <Alert className="bg-card">
              <Info aria-hidden="true" />
              <AlertDescription>{schedulerNote}</AlertDescription>
            </Alert>
          )}
          <Section
            id="jobs"
            className="scroll-mt-6"
            title="任务队列"
            description={autoRefresh ? "每 5 秒自动更新" : "无排队或运行任务 · 手动刷新"}
            actions={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={counts.finished === 0 || clear.isPending}
                  onClick={() => {
                    clear.reset()
                    setClearNote(null)
                    setClearTarget("finished")
                  }}
                >
                  清理已完成
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={counts.abnormal === 0 || clear.isPending}
                  onClick={() => {
                    clear.reset()
                    setClearNote(null)
                    setClearTarget("abnormal")
                  }}
                >
                  清理异常
                </Button>
              </>
            }
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                可清理：已完成 {counts.finished}
                {" · "}
                <span className={cn(counts.abnormal > 0 && "text-destructive")}>异常 {counts.abnormal}</span>
              </span>
              {clearNote && (
                <span role="status" className="text-muted-foreground">
                  {clearNote}
                </span>
              )}
            </div>
            {rows.length ? (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>任务</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>设备</TableHead>
                      <TableHead>进度</TableHead>
                      <TableHead>创建 / 开始</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((job) => {
                      const rowError =
                        stop.isError && stop.variables === job.id
                          ? stop.error
                          : pause.isError && pause.variables === job.id
                            ? pause.error
                            : resume.isError && resume.variables === job.id
                              ? resume.error
                              : cancel.isError && cancel.variables === job.id
                                ? cancel.error
                                : null
                      return (
                        <JobRow
                          key={job.id}
                          job={job}
                          error={rowError}
                          pending={{
                            stop: stop.isPending && stop.variables === job.id,
                            pause: pause.isPending && pause.variables === job.id,
                            resume: resume.isPending && resume.variables === job.id,
                            cancel: cancel.isPending && cancel.variables === job.id,
                          }}
                          onStop={() => {
                            stop.reset()
                            setStopTarget(job)
                          }}
                          onPause={() => pause.mutate(job.id)}
                          onResume={() => resume.mutate(job.id)}
                          onCancel={() => {
                            cancel.reset()
                            setCancelTarget(job)
                          }}
                        />
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <Empty title="当前没有任务">
                <p className="text-sm text-muted-foreground">提交训练或建立分析索引后，任务会出现在这里。</p>
              </Empty>
            )}
          </Section>
          <Section
            title="计算节点"
            description={
              nodes.length
                ? `${nodes.length} 个节点${gpuTotals.total > 0 ? ` · GPU 槽位 ${gpuTotals.used} / ${gpuTotals.total}` : ""}`
                : undefined
            }
          >
            {nodes.length ? (
              <div className="grid items-start gap-4 lg:grid-cols-2">
                {nodes.map((node) => (
                  <NodeCard key={node.id} node={node} />
                ))}
              </div>
            ) : (
              <Empty title="还没有节点资源记录">
                <p className="text-sm text-muted-foreground">
                  调度器启动后，节点会在这里上报 CPU、内存和 GPU 状态。
                </p>
              </Empty>
            )}
          </Section>
        </>
      )}
      {stopTarget && (
        <ConfirmDialog
          title="终止实验"
          description={
            <p>确定终止实验“{stopTarget.name}”吗？正在运行的训练会停止，已产生的日志和产物会保留。</p>
          }
          confirmLabel="终止实验"
          pending={stop.isPending}
          error={stop.error}
          onConfirm={() => stop.mutate(stopTarget.id)}
          onClose={() => setStopTarget(null)}
        />
      )}
      {cancelTarget && (
        <ConfirmDialog
          title="取消分析索引任务"
          description={
            <>
              <p>确定取消分析索引“{cancelTarget.name}”吗？</p>
              <p className="text-muted-foreground">
                取消会清空尚未开始的分析任务；正在读取的文件会完成，已分析的结果会保留。
              </p>
            </>
          }
          confirmLabel="取消任务"
          pending={cancel.isPending}
          error={cancel.error}
          onConfirm={() => cancel.mutate(cancelTarget.id)}
          onClose={() => setCancelTarget(null)}
        />
      )}
      {clearTarget && (
        <ConfirmDialog
          title={clearCategories[clearTarget].title}
          description={
            <>
              <p>
                确定清理 {clearTarget === "finished" ? counts.finished : counts.abnormal} 个
                {clearCategories[clearTarget].noun}吗？任务会从队列移除，实验和分析索引的记录与结果仍保留。
              </p>
              <p className="text-muted-foreground">运行中和等待中的任务不受影响。</p>
            </>
          }
          confirmLabel="清理任务"
          pending={clear.isPending}
          error={clear.error}
          onConfirm={() => clear.mutate(clearTarget)}
          onClose={() => setClearTarget(null)}
        />
      )}
    </PageShell>
  )
}
