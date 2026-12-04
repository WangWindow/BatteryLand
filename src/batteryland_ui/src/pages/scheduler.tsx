import { useQuery } from "@tanstack/react-query"
import { Info, Loader2, RefreshCw } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import type { ExperimentSummary, NodeResources } from "../api/types"
import { Empty, ErrorNotice, Loading, PageHeader, StateTag } from "../components/common"
import { bytes, date } from "../lib/format"
import { cn } from "../lib/utils"

export default function SchedulerPage() {
  const [refreshing, setRefreshing] = useState(false)
  const status = useQuery({
    queryKey: ["scheduler-status"],
    queryFn: ({ signal }) => api.scheduler(signal),
    refetchInterval: 5000,
  })
  const nodes = useQuery({
    queryKey: ["resources"],
    queryFn: ({ signal }) => api.resources(signal),
    refetchInterval: 5000,
  })
  const queue = useQuery({
    queryKey: ["scheduler-queue"],
    queryFn: ({ signal }) => api.queue(signal),
    refetchInterval: 2000,
  })
  async function refresh() {
    setRefreshing(true)
    try {
      await Promise.all([status.refetch(), nodes.refetch(), queue.refetch()])
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <div className="ui-root">
      <PageHeader
        title="任务与资源"
        description="查看调度状态、任务队列和最近一次资源采样。"
        actions={
          <Button disabled={refreshing} onClick={() => void refresh()}>
            {refreshing ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            立即刷新
          </Button>
        }
      />
      <ErrorNotice error={status.error ?? nodes.error ?? queue.error} />
      {status.isPending || nodes.isPending || queue.isPending ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-8">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
            <Summary label="调度器" value={status.data?.enabled ? "运行中" : "未启动"} />
            <Summary label="活跃任务" value={queue.data?.active.length ?? 0} />
            <Summary label="等待任务" value={queue.data?.waiting.length ?? 0} />
            <Summary label="派发状态" value={queue.data?.dispatch_paused ? "已暂停" : "正常"} />
          </div>
          {(status.data?.reason || queue.data?.reason) && (
            <Alert className="bg-card">
              <Info aria-hidden="true" />
              <AlertDescription>{status.data?.reason ?? queue.data?.reason}</AlertDescription>
            </Alert>
          )}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">计算节点</h2>
              <span className="text-xs text-muted-foreground">
                {nodes.data?.length ?? 0} 个节点 · 自动更新
              </span>
            </div>
            {nodes.data?.length ? (
              <div className="grid gap-4 lg:grid-cols-2">
                {nodes.data.map((node) => (
                  <NodeCard key={node.id} node={node} />
                ))}
              </div>
            ) : (
              <Empty title="还没有节点资源记录" />
            )}
          </section>
          {queue.data?.active.length ? <QueueSection title="正在运行" rows={queue.data.active} /> : null}
          {queue.data?.waiting.length ? <QueueSection title="等待调度" rows={queue.data.waiting} /> : null}
        </div>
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

function NodeCard({ node }: { node: NodeResources }) {
  const resources = node.resources
  const memoryUsed =
    resources.memory_total != null && resources.memory_available != null
      ? resources.memory_total - resources.memory_available
      : null
  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-semibold" title={node.id}>
            节点 {node.id.slice(0, 8)}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">采样时间 {date(node.last_seen_at)}</p>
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
      {resources.gpus?.length ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3.5">
          {resources.gpus.map((gpu) => (
            <div key={gpu.uuid} title={gpu.uuid}>
              <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-baseline gap-x-3 text-xs">
                <strong className="text-[13px]">GPU {gpu.cuda_index}</strong>
                <span className="text-muted-foreground">
                  利用率 {gpu.utilization_percent == null ? "—" : `${gpu.utilization_percent}%`}
                </span>
                <span className="text-right text-muted-foreground tabular-nums">
                  显存{" "}
                  {bytes(
                    gpu.total_bytes != null && gpu.free_bytes != null
                      ? gpu.total_bytes - gpu.free_bytes
                      : null,
                  )}{" "}
                  / {bytes(gpu.total_bytes)}
                </span>
              </div>
              <Meter
                className="mt-1.5"
                label={`GPU ${gpu.cuda_index} 利用率`}
                value={gpu.utilization_percent ?? 0}
              />
            </div>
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

function QueueSection({ title, rows }: { title: string; rows: ExperimentSummary[] }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">{rows.length} 个任务</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">实验</TableHead>
              <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">状态</TableHead>
              <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">设备</TableHead>
              <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">创建时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="px-4 py-3">
                  <Link to={`/experiments/${item.id}`} className="font-medium hover:text-primary">
                    {item.name}
                  </Link>
                </TableCell>
                <TableCell className="px-4 py-3">
                  <StateTag state={item.state} />
                </TableCell>
                <TableCell className="px-4 py-3">
                  {item.actual_device ?? item.effective_device ?? item.requested_device ?? "自动"}
                </TableCell>
                <TableCell className="px-4 py-3 text-muted-foreground">{date(item.created_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
