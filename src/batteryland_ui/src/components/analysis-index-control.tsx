import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, Pause, Play, RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import { ErrorNotice } from "@/components/common"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { api } from "../api/client"

type Props = {
  /** Restrict a new index job to these data sources; omit for every battery. */
  sourceIds?: string[]
  /** One row without the progress bar, for page headers. */
  compact?: boolean
  className?: string
}

/**
 * Start, pause and follow the background analysis of the battery files.
 *
 * Analysis reads one file at a time in a worker, so overview pages show this
 * control until every battery has a result. Polls only while a job runs.
 */
export function AnalysisIndexControl({ sourceIds, compact = false, className }: Props) {
  const client = useQueryClient()
  const index = useQuery({
    queryKey: ["battery-analysis-index"],
    queryFn: ({ signal }) => api.batteryAnalysisIndex(signal),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 2000 : false),
  })
  const refresh = () => client.invalidateQueries({ queryKey: ["battery-analysis-index"] })
  const start = useMutation({
    mutationFn: () => api.startBatteryAnalysisIndex(sourceIds),
    onSuccess: refresh,
  })
  const pause = useMutation({ mutationFn: () => api.pauseBatteryAnalysisIndex(), onSuccess: refresh })
  const resume = useMutation({ mutationFn: () => api.resumeBatteryAnalysisIndex(), onSuccess: refresh })
  const error = index.error ?? start.error ?? pause.error ?? resume.error
  const value = index.data
  const done = value ? value.analyzed + value.failed : 0
  const complete = Boolean(value && value.pending === 0)
  const percent = value && value.total > 0 ? Math.round((done / value.total) * 100) : 0
  // Several worker processes read at once; name the first and count the rest.
  const files = value?.active_files ?? []
  const reading = files.length
    ? files.length > 1
      ? `正在读取 ${files[0]} 等 ${files.length} 个文件`
      : `正在读取 ${files[0]}`
    : value?.current
      ? `正在读取 ${String(value.current.file_name)}`
      : null
  let action: ReactNode
  if (value?.state === "running") {
    action = (
      <Button variant="outline" size="sm" onClick={() => pause.mutate()} disabled={pause.isPending}>
        <Pause className="size-4" />
        暂停
      </Button>
    )
  } else if (value?.state === "paused") {
    action = (
      <Button size="sm" onClick={() => resume.mutate()} disabled={resume.isPending}>
        <Play className="size-4" />
        继续
      </Button>
    )
  } else {
    action = (
      <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending || index.isPending}>
        {start.isPending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
        {complete ? "检查新文件" : "建立分析索引"}
      </Button>
    )
  }
  return (
    <div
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
          {!compact && value?.state === "running" && reading ? (
            <p className="truncate text-xs text-muted-foreground">{reading}</p>
          ) : null}
        </div>
        {value?.failed ? <span className="text-xs text-destructive">{value.failed} 块读取失败</span> : null}
        {action}
      </div>
      {!compact && value && value.total > 0 ? (
        <div
          role="progressbar"
          aria-label="电池分析进度"
          aria-valuemin={0}
          aria-valuemax={value.total}
          aria-valuenow={done}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      {!compact && value?.state === "paused" && !value.error ? (
        <p className="text-xs text-muted-foreground">已暂停；已分析的结果会保留，可随时继续。</p>
      ) : null}
      {value?.error ? (
        <p className="text-xs text-destructive" role="alert">
          分析结果保存失败，索引已自动暂停。排除下面的问题后点「继续」：
          {value.error}
        </p>
      ) : null}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  )
}
