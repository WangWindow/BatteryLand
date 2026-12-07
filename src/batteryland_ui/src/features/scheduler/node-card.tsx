import type { NodeResources } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { bytes, date } from "@/lib/format"
import { cn } from "@/lib/utils"

export function NodeCard({ node }: { node: NodeResources }) {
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
      title={gpu.uuid ?? undefined}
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
