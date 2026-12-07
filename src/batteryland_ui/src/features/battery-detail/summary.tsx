import type { Schema } from "@/api/types"
import { StatCard } from "@/components/common"
import { Skeleton } from "@/components/ui/skeleton"
import { formatCount } from "@/lib/format"
import { formatAh } from "./model"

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
      <StatCard
        label="数据集 EOL 标签"
        value={
          pending ? (
            <Skeleton className="h-7 w-20 bg-foreground/10" />
          ) : label == null ? (
            "无标签"
          ) : (
            formatCount(label)
          )
        }
        unit={label == null ? undefined : "Cycle"}
      />
      <StatCard
        label="详细曲线记录"
        value={
          pending ? <Skeleton className="h-7 w-20 bg-foreground/10" /> : formatCount(summary?.cycle_count)
        }
        unit="个 Cycle"
      />
      <StatCard
        label="首个有效放电容量"
        value={
          pending ? <Skeleton className="h-7 w-20 bg-foreground/10" /> : formatAh(summary?.first_discharge_ah)
        }
        unit="Ah"
      />
      <StatCard
        label="标称容量"
        value={pending ? <Skeleton className="h-7 w-20 bg-foreground/10" /> : formatAh(nominal)}
        unit="Ah"
      />
    </section>
  )
}
