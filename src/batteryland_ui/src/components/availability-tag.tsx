import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

/** Compact availability badge shared by the battery workbench and split member tables. */
export function AvailabilityTag({ availability }: { availability: string }) {
  const config =
    availability === "available"
      ? { label: "可用", className: "border-success/30 bg-success/10 text-success" }
      : availability === "missing"
        ? { label: "文件不存在", className: "border-destructive/30 bg-destructive/10 text-destructive" }
        : {
            label: `状态异常 · ${availability}`,
            className: "border-warning/30 bg-warning/10 text-warning",
          }
  return (
    <Badge
      variant="outline"
      className={cn("h-5 rounded-full px-2 text-[11px] font-medium", config.className)}
    >
      {config.label}
    </Badge>
  )
}
