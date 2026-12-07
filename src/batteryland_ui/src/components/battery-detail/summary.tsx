import type { Schema } from "@/api/types"
import { Skeleton } from "@/components/ui/skeleton"
import { formatAh, formatCount } from "./model"

function Metric({
  label,
  value,
  unit,
  pending,
}: {
  label: string
  value: string
  unit?: string
  pending?: boolean
}) {
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      {pending ? (
        <Skeleton className="mt-2 h-7 w-20 bg-foreground/10" />
      ) : (
        <p className="mt-1 flex items-baseline gap-1.5">
          <span className="text-2xl leading-tight font-semibold tabular-nums">{value}</span>
          {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
        </p>
      )}
    </div>
  )
}

export function BatterySummary({
  summary,
  pending = false,
}: {
  summary: Schema["BatteryAnalysisSummary"] | null
  pending?: boolean
}) {
  const metadata = summary?.metadata ?? null
  const label = summary?.label ?? null
  const nominal =
    metadata && typeof metadata.nominal_capacity_in_Ah === "number" ? metadata.nominal_capacity_in_Ah : null
  return (
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="电池概要" aria-busy={pending}>
      <Metric
        label="数据集 EOL 标签"
        value={label == null ? "无标签" : formatCount(label)}
        unit={label == null ? undefined : "Cycle"}
        pending={pending}
      />
      <Metric
        label="详细曲线记录"
        value={formatCount(summary?.cycle_count)}
        unit="个 Cycle"
        pending={pending}
      />
      <Metric
        label="首个有效放电容量"
        value={formatAh(summary?.first_discharge_ah)}
        unit="Ah"
        pending={pending}
      />
      <Metric label="标称容量" value={formatAh(nominal)} unit="Ah" pending={pending} />
    </section>
  )
}
