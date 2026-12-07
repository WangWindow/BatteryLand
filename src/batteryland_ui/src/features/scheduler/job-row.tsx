import { ArrowRight, Loader2 } from "lucide-react"
import { Link } from "react-router-dom"
import type { Job } from "@/api/types"
import { StateTag } from "@/components/common"
import { Button } from "@/components/ui/button"
import { TableCell, TableRow } from "@/components/ui/table"
import { date } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  analysisLiveStates,
  cancellableStates,
  deviceName,
  errorMessage,
  pauseReason,
  resumeReason,
  trainStoppableStates,
} from "./model"

export function JobRow({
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
      <TableCell className="max-w-[360px] min-w-[220px] align-top whitespace-normal">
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
      <TableCell className="align-top">
        <span className="text-xs text-muted-foreground">{job.kind === "train" ? "训练" : "分析索引"}</span>
      </TableCell>
      <TableCell className="align-top whitespace-normal">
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
      <TableCell className="align-top">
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
      <TableCell className="align-top">
        <JobProgress job={job} />
      </TableCell>
      <TableCell className="align-top">
        <div className="flex flex-col gap-0.5 text-xs">
          <span>{date(job.created_at)}</span>
          <span className="text-muted-foreground">
            {job.started_at ? `开始 ${date(job.started_at)}` : "尚未开始"}
          </span>
        </div>
      </TableCell>
      <TableCell className="align-top whitespace-normal">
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
