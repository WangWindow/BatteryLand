import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** The one bordered card around a chart. */
export function ChartFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-lg border border-border bg-card p-4", className)}>{children}</div>
  )
}

/** Centered placeholder for a chart that is loading, empty or unavailable. */
export function ChartMessage({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex h-[360px] items-center justify-center px-6 text-center text-sm text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  )
}
