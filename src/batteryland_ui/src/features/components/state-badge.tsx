import { Badge } from "@/components/ui/badge"
import type { ComponentState } from "@/lib/task-support"
import { cn } from "@/lib/utils"

export function StateBadge({ state }: { state: ComponentState }) {
  const label = state === "enabled" ? null : state === "disabled" ? "已禁用" : "已删除"
  if (!label) return null
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 px-1.5 text-[10px]",
        state === "disabled"
          ? "border-warning/30 bg-warning/10 text-warning"
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      {label}
    </Badge>
  )
}
