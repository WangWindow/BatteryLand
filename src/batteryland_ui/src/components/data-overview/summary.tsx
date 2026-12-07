import { StatCard } from "@/components/common"
import { Skeleton } from "@/components/ui/skeleton"
import { formatCount } from "@/lib/format"
import type { SummaryCounts } from "./model"

export function OverviewSummary({
  counts,
  pending,
  unavailable = false,
}: {
  counts: SummaryCounts
  pending: boolean
  unavailable?: boolean
}) {
  const value = (count: number) =>
    pending ? (
      <Skeleton className="h-7 w-16 bg-foreground/10" />
    ) : unavailable ? (
      <span className="text-muted-foreground">—</span>
    ) : (
      formatCount(count)
    )
  return (
    <section
      className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      aria-label="数据规模"
      aria-busy={pending}
    >
      <StatCard label="去重电池" value={value(counts.cells)} />
      <StatCard label="数据来源" value={value(counts.sources)} />
      <StatCard label="有寿命标签" value={value(counts.labeled)} />
      <StatCard label="标签超出详细曲线" value={value(counts.beyond)} />
    </section>
  )
}
