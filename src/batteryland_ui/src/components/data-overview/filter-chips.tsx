import { X } from "lucide-react"
import { cn } from "@/lib/utils"
import { type FilterChip, type Filters, filterChips } from "./model"

export function FilterChips({
  filters,
  onRemove,
  className,
}: {
  filters: Filters
  onRemove: (id: FilterChip["id"]) => void
  className?: string
}) {
  const chips = filterChips(filters)
  if (!chips.length) return null
  return (
    <fieldset className={cn("m-0 min-w-0 border-0 p-0", className)}>
      <legend className="sr-only">当前筛选条件</legend>
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => onRemove(chip.id)}
            aria-label={`移除筛选：${chip.label} ${chip.display}`}
            className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-info/30 bg-info/10 px-2 text-xs text-info transition-colors hover:bg-info/15 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <span className="truncate">
              {chip.label}：{chip.display}
            </span>
            <X className="size-3 shrink-0" aria-hidden="true" />
          </button>
        ))}
      </div>
    </fieldset>
  )
}
