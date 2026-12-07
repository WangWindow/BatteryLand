import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowRight, Info, Loader2, RefreshCw } from "lucide-react"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import type { Job, NodeResources } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, PageHeader, StateTag } from "../components/common"
import { bytes, date } from "../lib/format"
import { queueCounts } from "../lib/queue"
import { cn } from "../lib/utils"

const analysisLiveStates = new Set(["queued", "starting", "running", "pausing", "paused"])
const activeStates = new Set(["starting", "running", "stopping", "pausing", "paused"])
const runningStates = new Set(["starting", "running", "stopping", "pausing"])
const autoStates = new Set(["queued", "starting", "running", "stopping", "pausing"])
const trainStoppableStates = new Set(["queued", "starting", "running", "stopping"])
const cancellableStates = new Set(["queued", "starting", "running", "pausing", "paused"])

/** Queue slices the cleanup actions can sweep; running and waiting jobs are never offered. */
const clearCategories = {
  finished: { title: "清理已完成任务", noun: "已完成的任务" },
  abnormal: { title: "清理异常任务", noun: "异常任务（失败、已停止、已取消、需检查）" },
} as const
type ClearCategory = keyof typeof clearCategories

function autoRefreshJob(job: Job): boolean {
  return autoStates.has(job.state)
}

function jobRank(job: Job): number {
  if (job.state === "queued") return 0
  if (activeStates.has(job.state)) return 1
  return 2
}

function timestamp(value: string | null): number {
  const parsed = Date.parse(value ?? "")
  return Number.isFinite(parsed) ? parsed : 0
}

function deviceName(value: string | null): string {
  return value && value !== "auto" ? value : "自动"
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pauseReason(state: string): string {
  if (state === "queued") return "任务尚未开始运行。"
  if (state === "starting") return "任务正在启动。"
  if (state === "pausing") return "任务正在暂停。"
  if (state === "paused") return "任务已暂停。"
  return "当前状态不能暂停。"
}

function resumeReason(state: string): string {
  if (state === "queued") return "任务仍在排队，尚未开始。"
  if (state === "starting") return "任务正在启动。"
  if (state === "running") return "任务正在运行，无需继续。"
  if (state === "pausing") return "任务正在暂停，请稍候。"
  return "只有已暂停的任务可以继续。"
}

export default function SchedulerPage() {
  const client = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const [stopTarget, setStopTarget] = useState<Job | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Job | null>(null)
  const [clearTarget, setClearTarget] = useState<ClearCategory | null>(null)
  const [clearNote, setClearNote] = useState<string | null>(null)
  const jobs = useQuery({
    queryKey: ["scheduler-jobs"],
    queryFn: ({ signal }) => api.schedulerJobs(signal),
    refetchInterval: (query) =>
      Array.isArray(query.state.data) && query.state.data.some(autoRefreshJob) ? 5000 : false,
  })
  // A malformed payload must not white-screen the page; render the empty state instead.
  const jobRows: Job[] = Array.isArray(jobs.data) ? jobs.data : []
  const autoRefresh = jobRows.some(autoRefreshJob)
  const resources = useQuery({
    queryKey: ["resources"],
    queryFn: ({ signal }) => api.resources(signal),
    refetchInterval: autoRefresh ? 5000 : false,
  })
  const status = useQuery({
    queryKey: ["scheduler-status"],
    queryFn: ({ signal }) => api.scheduler(signal),
    refetchInterval: autoRefresh ? 5000 : false,
  })

  async function invalidateScheduler() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["scheduler-jobs"] }),
      client.invalidateQueries({ queryKey: ["scheduler-status"] }),
      client.invalidateQueries({ queryKey: ["resources"] }),
      client.invalidateQueries({ queryKey: ["battery-analysis-index"] }),
    ])
  }

  const stop = useMutation({
    mutationFn: (id: string) => api.stop(id),
    onSuccess: () => {
      setStopTarget(null)
      void invalidateScheduler()
      void client.invalidateQueries({ queryKey: ["experiments"] })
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
    <div className="ui-root">
      <PageHeader
        title="任务与资源"
        description="查看训练和分析索引任务、GPU 槽位与节点资源。"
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
        <div className="flex flex-col gap-8">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
            <Summary label="调度器" value={status.data ? (status.data.enabled ? "运行中" : "未启动") : "—"} />
            <Summary label="计算节点" value={resources.data ? `${nodes.length} 个` : "—"} />
            <Summary label="等待任务" value={jobRows.length ? waitingCount : "—"} />
            <Summary label="进行中" value={jobRows.length ? activeCount : "—"} />
          </div>
          {schedulerNote && (
            <Alert className="bg-card">
              <Info aria-hidden="true" />
              <AlertDescription>{schedulerNote}</AlertDescription>
            </Alert>
          )}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">任务队列</h2>
              <span className="text-xs text-muted-foreground">
                {autoRefresh ? "每 5 秒自动更新" : "无排队或运行任务 · 手动刷新"}
              </span>
            </div>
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
              <div className="ml-auto flex items-center gap-2">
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
              </div>
            </div>
            {rows.length ? (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        任务
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        类型
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        状态
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        设备
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        进度
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        创建 / 开始
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                        操作
                      </TableHead>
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
          </section>
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">计算节点</h2>
              <span className="text-xs text-muted-foreground">
                {nodes.length} 个节点
                {gpuTotals.total > 0 ? ` · GPU 槽位 ${gpuTotals.used} / ${gpuTotals.total}` : ""}
              </span>
            </div>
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
          </section>
        </div>
      )}
      {stopTarget && (
        <Modal
          title="终止实验"
          onClose={() => {
            if (!stop.isPending) setStopTarget(null)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={stop.isPending} onClick={() => setStopTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={stop.isPending}
                onClick={() => stop.mutate(stopTarget.id)}
              >
                {stop.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                终止实验
              </Button>
            </div>
          }
        >
          <p>确定终止实验“{stopTarget.name}”吗？正在运行的训练会停止，已产生的日志和产物会保留。</p>
          <ErrorNotice error={stop.error} />
        </Modal>
      )}
      {cancelTarget && (
        <Modal
          title="取消分析索引任务"
          onClose={() => {
            if (!cancel.isPending) setCancelTarget(null)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={cancel.isPending} onClick={() => setCancelTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(cancelTarget.id)}
              >
                {cancel.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                取消任务
              </Button>
            </div>
          }
        >
          <p>确定取消分析索引“{cancelTarget.name}”吗？</p>
          <p className="text-muted-foreground">
            取消会清空尚未开始的分析任务；正在读取的文件会完成，已分析的结果会保留。
          </p>
          <ErrorNotice error={cancel.error} />
        </Modal>
      )}
      {clearTarget && (
        <Modal
          title={clearCategories[clearTarget].title}
          onClose={() => {
            if (!clear.isPending) setClearTarget(null)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={clear.isPending} onClick={() => setClearTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={clear.isPending}
                onClick={() => clear.mutate(clearTarget)}
              >
                {clear.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                清理任务
              </Button>
            </div>
          }
        >
          <p>
            确定清理 {clearTarget === "finished" ? counts.finished : counts.abnormal} 个
            {clearCategories[clearTarget].noun}吗？任务会从队列移除，实验和分析索引的记录与结果仍保留。
          </p>
          <p className="text-muted-foreground">运行中和等待中的任务不受影响。</p>
          <ErrorNotice error={clear.error} />
        </Modal>
      )}
    </div>
  )
}

function Summary({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0 bg-card px-4 py-3.5">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-1 block text-lg font-semibold tabular-nums">{value}</strong>
    </div>
  )
}

function JobRow({
  job,
  error,
  pending,
  onStop,
  onPause,
  onResume,
  onCancel,
}: {
  job: Job
  error: unknown
  pending: { stop: boolean; pause: boolean; resume: boolean; cancel: boolean }
  onStop: () => void
  onPause: () => void
  onResume: () => void
  onCancel: () => void
}) {
  const canPause = job.kind === "analysis_index" && job.state === "running"
  const canResume = job.kind === "analysis_index" && job.state === "paused"
  const canCancel = job.kind === "analysis_index" && cancellableStates.has(job.state)
  const canStop = job.kind === "train" && trainStoppableStates.has(job.state)
  const showAnalysisActions = job.kind === "analysis_index" && analysisLiveStates.has(job.state)
  const assigned = job.assigned_device ?? (job.state === "queued" ? "等待分配" : "—")

  return (
    <TableRow>
      <TableCell className="max-w-[360px] min-w-[220px] px-4 py-3 align-top whitespace-normal">
        <div className="flex min-w-0 flex-col gap-1">
          {job.kind === "train" ? (
            <Link
              to={`/experiments/${encodeURIComponent(job.experiment_id ?? job.id)}`}
              className="font-medium leading-snug hover:text-primary hover:underline"
            >
              {job.name}
            </Link>
          ) : (
            <span className="font-medium leading-snug">{job.name}</span>
          )}
          {job.error && (
            <p className="text-xs break-words text-destructive" title={job.error}>
              {job.error}
            </p>
          )}
        </div>
      </TableCell>
      <TableCell className="px-4 py-3 align-top">
        <span className="text-xs text-muted-foreground">{job.kind === "train" ? "训练" : "分析索引"}</span>
      </TableCell>
      <TableCell className="px-4 py-3 align-top whitespace-normal">
        <div className="flex flex-col gap-1">
          <StateTag state={job.state} />
          {job.state === "queued" ? (
            <span className="text-[11px] whitespace-nowrap text-muted-foreground">等待调度器分配资源</span>
          ) : null}
          {job.state === "pausing" ? (
            <span className="text-[11px] whitespace-nowrap text-muted-foreground">等待当前文件处理完</span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="px-4 py-3 align-top">
        <div className="flex items-center gap-1.5 text-[13px]">
          <span
            className={cn(job.requested_device && job.requested_device !== "auto" && "font-mono text-xs")}
          >
            {deviceName(job.requested_device)}
          </span>
          <ArrowRight className="size-3 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">分配给</span>
          <span
            className={cn(
              !job.assigned_device && "text-muted-foreground",
              job.assigned_device && "font-mono text-xs",
            )}
          >
            {assigned}
          </span>
        </div>
      </TableCell>
      <TableCell className="px-4 py-3 align-top">
        <JobProgress job={job} />
      </TableCell>
      <TableCell className="px-4 py-3 align-top">
        <div className="flex flex-col gap-0.5 text-xs">
          <span>{date(job.created_at)}</span>
          <span className="text-muted-foreground">
            {job.started_at ? `开始 ${date(job.started_at)}` : "尚未开始"}
          </span>
        </div>
      </TableCell>
      <TableCell className="px-4 py-3 align-top whitespace-normal">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {canStop && (
              <Button variant="destructive" size="xs" disabled={pending.stop} onClick={onStop}>
                {pending.stop && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                终止实验
              </Button>
            )}
            {showAnalysisActions && (
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!canPause || pending.pause}
                  title={canPause ? undefined : pauseReason(job.state)}
                  aria-label={`暂停 ${job.name}`}
                  onClick={onPause}
                >
                  {pending.pause && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                  暂停
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!canResume || pending.resume}
                  title={canResume ? undefined : resumeReason(job.state)}
                  aria-label={`继续 ${job.name}`}
                  onClick={onResume}
                >
                  {pending.resume && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                  继续
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-destructive hover:text-destructive"
                  disabled={!canCancel || pending.cancel}
                  aria-label={`取消 ${job.name}`}
                  onClick={onCancel}
                >
                  {pending.cancel && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                  取消
                </Button>
              </>
            )}
            {!canStop && !showAnalysisActions && <span className="text-xs text-muted-foreground">—</span>}
          </div>
          {error ? (
            <p className="max-w-60 text-xs break-words text-destructive" role="alert">
              {errorMessage(error)}
            </p>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  )
}

function JobProgress({ job }: { job: Job }) {
  const progress = job.progress
  if (!progress || progress.total <= 0) {
    return <span className="text-xs text-muted-foreground">—</span>
  }
  const done = progress.analyzed + progress.failed
  const jobTotal = progress.job_total ?? 0
  const jobDone = progress.job_done ?? 0
  const showJob = jobTotal > 0
  const percent = Math.round(((showJob ? jobDone : done) / (showJob ? jobTotal : progress.total)) * 100)
  return (
    <div className="flex min-w-[150px] flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="tabular-nums">
          {progress.analyzed.toLocaleString()}
          <span className="text-muted-foreground"> / {progress.total.toLocaleString()}</span>
        </span>
        <span className="text-muted-foreground tabular-nums">{percent}%</span>
      </div>
      {showJob ? (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          本次 {jobDone.toLocaleString()} / {jobTotal.toLocaleString()}
        </span>
      ) : null}
      <div
        role="progressbar"
        aria-label={`${job.name} 分析进度`}
        aria-valuemin={0}
        aria-valuemax={showJob ? jobTotal : progress.total}
        aria-valuenow={showJob ? jobDone : done}
        className="h-1.5 w-36 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </div>
      {progress.failed > 0 ? (
        <span className="text-[11px] text-destructive">
          {progress.failed.toLocaleString()} 个文件读取失败
        </span>
      ) : null}
    </div>
  )
}

function NodeCard({ node }: { node: NodeResources }) {
  const resources = node.resources
  const memoryUsed =
    resources.memory_total != null && resources.memory_available != null
      ? resources.memory_total - resources.memory_available
      : null
  const gpus = resources.gpus ?? []
  const slots = gpus.reduce(
    (total, gpu) => {
      total.used += gpu.slots_used ?? 0
      total.total += gpu.slots_total ?? 0
      return total
    },
    { used: 0, total: 0 },
  )
  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-semibold" title={node.id}>
            节点 {node.id.slice(0, 8)}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            最近上报 {date(node.last_seen_at)}
            {slots.total > 0 ? ` · GPU 槽位 ${slots.used} / ${slots.total}` : ""}
          </p>
        </div>
        <Badge variant="outline" className="border-success/30 bg-success/10 text-success">
          在线
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Resource
          label="CPU 使用率"
          value={resources.cpu_percent == null ? "—" : `${resources.cpu_percent.toFixed(1)}%`}
          percent={resources.cpu_percent ?? 0}
        />
        <Resource
          label="内存"
          value={memoryUsed == null ? "—" : `${bytes(memoryUsed)} / ${bytes(resources.memory_total)}`}
          percent={resources.memory_total ? ((memoryUsed ?? 0) / resources.memory_total) * 100 : 0}
        />
      </div>
      {gpus.length ? (
        <div className="grid gap-2 border-t border-border pt-3.5 xl:grid-cols-2">
          {gpus.map((gpu) => (
            <GpuCard key={gpu.uuid || gpu.cuda_index} gpu={gpu} />
          ))}
        </div>
      ) : (
        <p className="border-t border-border pt-3 text-xs text-muted-foreground">
          {resources.reason ?? "未发现可用 GPU"}
        </p>
      )}
    </article>
  )
}

function GpuCard({ gpu }: { gpu: NonNullable<NodeResources["resources"]["gpus"]>[number] }) {
  const usedMemory =
    gpu.memory_used_bytes ??
    (gpu.total_bytes != null && gpu.free_bytes != null ? gpu.total_bytes - gpu.free_bytes : null)
  const freeMemory =
    gpu.free_bytes ?? (gpu.total_bytes != null && usedMemory != null ? gpu.total_bytes - usedMemory : null)
  const slotTotal = gpu.slots_total ?? null
  const slotUsed = gpu.slots_used ?? (slotTotal != null ? 0 : null)
  return (
    <article
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3"
      title={gpu.uuid}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <strong className="font-mono text-[13px]">GPU {gpu.cuda_index}</strong>
        <span className="text-xs text-muted-foreground tabular-nums">
          槽位{" "}
          <strong
            className={cn(
              "font-medium",
              slotTotal != null && slotUsed != null && slotUsed >= slotTotal && slotTotal > 0
                ? "text-warning"
                : "text-foreground",
            )}
          >
            {slotUsed ?? "—"}
          </strong>{" "}
          / {slotTotal ?? "—"}
        </span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
        <span className="text-muted-foreground">
          利用率{" "}
          <strong className="font-medium text-foreground tabular-nums">
            {gpu.utilization_percent == null ? "—" : `${gpu.utilization_percent}%`}
          </strong>
        </span>
        <span className="text-right text-muted-foreground">
          显存 <strong className="font-medium text-foreground tabular-nums">{bytes(usedMemory)}</strong> /{" "}
          {bytes(gpu.total_bytes)}
        </span>
      </div>
      <Meter label={`GPU ${gpu.cuda_index} 利用率`} value={gpu.utilization_percent ?? 0} />
      <p className="text-[11px] text-muted-foreground">空闲显存 {bytes(freeMemory)}</p>
      {gpu.reason ? <p className="text-[11px] text-muted-foreground">{gpu.reason}</p> : null}
    </article>
  )
}

function Resource({ label, value, percent }: { label: string; value: string; percent: number }) {
  return (
    <div className="min-w-0">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-1 mb-2 block text-[15px] font-semibold tabular-nums">{value}</strong>
      <Meter label={label} value={percent} />
    </div>
  )
}

function Meter({ label, value, className }: { label: string; value: number; className?: string }) {
  const percent = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)}
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </div>
  )
}
