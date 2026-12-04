import { Skeleton } from "@/components/ui/skeleton"
import { formatCount, type SummaryCounts } from "./model"

function Metric({
  label,
  value,
  pending,
  unavailable,
}: {
  label: string
  value: number
  pending: boolean
  unavailable: boolean
}) {
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      {pending ? (
        <Skeleton className="mt-2 h-7 w-16 bg-foreground/10" />
      ) : unavailable ? (
        <p className="mt-1 text-2xl leading-tight font-semibold text-muted-foreground">—</p>
      ) : (
        <p className="mt-1 text-2xl leading-tight font-semibold tabular-nums">{formatCount(value)}</p>
      )}
    </div>
  )
}

export function OverviewSummary({
  counts,
  pending,
  unavailable = false,
}: {
  counts: SummaryCounts
  pending: boolean
  unavailable?: boolean
}) {
  return (
    <section
      className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      aria-label="数据规模"
      aria-busy={pending}
    >
      <Metric label="去重电池" value={counts.cells} pending={pending} unavailable={unavailable} />
      <Metric label="数据来源" value={counts.sources} pending={pending} unavailable={unavailable} />
      <Metric label="有寿命标签" value={counts.labeled} pending={pending} unavailable={unavailable} />
      <Metric label="标签超出详细曲线" value={counts.beyond} pending={pending} unavailable={unavailable} />
    </section>
  )
}
