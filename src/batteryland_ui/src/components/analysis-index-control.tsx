import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, Pause, Play, RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import { ErrorNotice } from "@/components/common"
import { Button } from "@/components/ui/button"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { api } from "../api/client"
import type { Job } from "../api/types"

type Props = {
  /** Restrict a new index job to these data sources; omit for every battery. */
  sourceIds?: string[]
  /** One row without the progress bar, for page headers. */
  compact?: boolean
  className?: string
}

const liveStates = new Set(["queued", "starting", "running", "pausing", "paused"])
const pollingStates = new Set(["queued", "starting", "running", "pausing"])
const runningStates = new Set(["starting", "running"])
const statePriority: Record<string, number> = {
  running: 0,
  pausing: 1,
  starting: 2,
  paused: 3,
  queued: 4,
}

function liveAnalysisJob(jobs: Job[] | undefined): Job | undefined {
  return jobs
    ?.filter((job) => job.kind === "analysis_index" && liveStates.has(job.state))
    .sort((left, right) => {
      const priority = (statePriority[left.state] ?? 9) - (statePriority[right.state] ?? 9)
      if (priority !== 0) return priority
      return Date.parse(right.created_at) - Date.parse(left.created_at)
    })[0]
}

/**
 * Start, pause and follow the background analysis of the battery files.
 *
 * The scheduler owns the job and its resource admission; progress still comes
 * from the analysis index, which reports one file at a time. Polls only while
 * the job is queued or active.
 */
export function AnalysisIndexControl({ sourceIds, compact = false, className }: Props) {
  const client = useQueryClient()
  const jobs = useQuery({
    queryKey: qk.schedulerJobs(),
    queryFn: ({ signal }) => api.schedulerJobs(signal),
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.kind === "analysis_index" && pollingStates.has(job.state))
        ? 2000
        : false,
  })
  const current = liveAnalysisJob(jobs.data)
  const index = useQuery({
    queryKey: qk.batteryAnalysisIndex(),
    queryFn: ({ signal }) => api.batteryAnalysisIndex(signal),
    refetchInterval: (query) => {
      const state = query.state.data?.state
      return state === "running" || (current && runningStates.has(current.state)) ? 2000 : false
    },
  })

  function putJob(job: Job) {
    client.setQueryData<Job[]>(qk.schedulerJobs(), (existing = []) => {
      const position = existing.findIndex((item) => item.id === job.id)
      if (position < 0) return [job, ...existing]
      const next = [...existing]
      next[position] = job
      return next
    })
  }
  const refreshProgress = () => invalidateQueries(client, qk.batteryAnalysisIndex())
  const start = useMutation({
    mutationFn: (force: boolean) => api.startAnalysisIndexJob(sourceIds, force),
    onSuccess: (job) => {
      putJob(job)
      void refreshProgress()
    },
  })
  const pause = useMutation({
    mutationFn: (id: string) => api.pauseAnalysisIndexJob(id),
    onSuccess: (job) => {
      putJob(job)
      void refreshProgress()
    },
  })
  const resume = useMutation({
    mutationFn: (id: string) => api.resumeAnalysisIndexJob(id),
    onSuccess: (job) => {
      putJob(job)
      void refreshProgress()
    },
  })

  const error = index.error ?? jobs.error ?? start.error ?? pause.error ?? resume.error
  const value = index.data
  const state = current?.state
  const done = value ? value.analyzed + value.failed : 0
  const complete = Boolean(value && value.pending === 0 && value.failed === 0)
  const activeJobState = state ?? value?.state
  const jobProgress =
    value?.job && value.job.total > 0 && activeJobState && liveStates.has(activeJobState) ? value.job : null
  const barDone = jobProgress ? jobProgress.done : done
  const barTotal = jobProgress ? jobProgress.total : (value?.total ?? 0)
  const percent = barTotal > 0 ? Math.round((barDone / barTotal) * 100) : 0
  // A job has no counters until the scheduler admits it; never dress coverage up as its progress.
  const waitingForAdmission = Boolean(current && !jobProgress && (state === "queued" || state === "starting"))
  const upToDate =
    value?.job && value.state === "idle" && !current && value.job.total === 0 && value.job.up_to_date > 0
      ? value.job.up_to_date
      : null
  // Several worker processes read at once; name the first and count the rest.
  const files = value?.active_files ?? []
  const reading = files.length
    ? files.length > 1
      ? `正在读取 ${files[0]} 等 ${files.length} 个文件`
      : `正在读取 ${files[0]}`
    : value?.current
      ? `正在读取 ${String(value.current.file_name)}`
      : null

  let statusLine: string | null = null
  if (state === "queued") statusLine = "已排队，调度器分配资源后开始。"
  else if (state === "starting") statusLine = "正在启动分析进程，尚未开始读取文件。"
  else if (state === "running") statusLine = reading ?? "分析进程正在读取电池文件。"
  else if (state === "pausing") statusLine = "正在暂停，等待当前文件处理完。"
  else if (state === "paused") statusLine = value?.error ? null : "已暂停；已分析的结果会保留，可随时继续。"
  else if (!current && value?.state === "running") statusLine = reading ?? "分析进程正在读取电池文件。"
  else if (!current && value?.state === "paused")
    statusLine = value?.error ? null : "已暂停；已分析的结果会保留，可随时继续。"

  let action: ReactNode
  if (state === "running" && current) {
    action = (
      <Button variant="outline" size="sm" onClick={() => pause.mutate(current.id)} disabled={pause.isPending}>
        {pause.isPending ? <Loader2 className="size-4 animate-spin" /> : <Pause className="size-4" />}
        暂停
      </Button>
    )
  } else if (state === "paused" && current) {
    action = (
      <Button size="sm" onClick={() => resume.mutate(current.id)} disabled={resume.isPending}>
        {resume.isPending ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
        继续
      </Button>
    )
  } else if (!current && value?.state !== "running" && value?.state !== "paused") {
    action = (
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          onClick={() => start.mutate(complete)}
          disabled={start.isPending || index.isPending || jobs.isPending}
        >
          {start.isPending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {complete ? "重建索引" : "建立分析索引"}
        </Button>
        {!complete && !compact ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => start.mutate(true)}
            disabled={start.isPending || index.isPending || jobs.isPending}
          >
            强制重建
          </Button>
        ) : null}
      </div>
    )
  } else {
    // The analysis is live but the scheduler has not returned its job yet.
    action = null
  }

  return (
    <div
      data-slot="analysis-index-control"
      className={cn(
        "flex flex-col gap-3",
        !compact && "rounded-lg border border-border bg-card px-4 py-3",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {value
              ? `已分析 ${value.analyzed.toLocaleString()} / ${value.total.toLocaleString()} 块电池`
              : "正在读取分析进度…"}
          </p>
          {statusLine && (!compact || state === "queued") ? (
            <p className="truncate text-xs text-muted-foreground">{statusLine}</p>
          ) : null}
          {!statusLine && upToDate != null ? (
            <p className="truncate text-xs text-muted-foreground">
              全部 {upToDate.toLocaleString()} 块电池已是最新
            </p>
          ) : null}
        </div>
        {value?.failed ? <span className="text-xs text-destructive">{value.failed} 块读取失败</span> : null}
        {action}
      </div>
      {!compact && waitingForAdmission ? (
        <div
          role="progressbar"
          aria-label="电池分析进度"
          aria-busy="true"
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />
        </div>
      ) : !compact && barTotal > 0 ? (
        <div className="flex flex-col gap-1.5">
          {jobProgress ? (
            <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                本次 {jobProgress.done.toLocaleString()} / {jobProgress.total.toLocaleString()}
              </span>
              <span className="tabular-nums">{percent}%</span>
            </div>
          ) : null}
          <div
            role="progressbar"
            aria-label="电池分析进度"
            aria-valuemin={0}
            aria-valuemax={barTotal}
            aria-valuenow={barDone}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
        </div>
      ) : null}
      {value?.error ? (
        <p className="text-xs text-destructive" role="alert">
          分析结果保存失败，索引已自动暂停。排除下面的问题后点「继续」：
          {value.error}
        </p>
      ) : null}
      {current?.error ? (
        <p className="text-xs text-destructive" role="alert">
          调度器报告：{current.error}
        </p>
      ) : null}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  )
}
