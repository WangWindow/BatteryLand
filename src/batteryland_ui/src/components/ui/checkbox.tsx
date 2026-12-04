import type * as React from "react"
import { cn } from "@/lib/utils"

/**
 * Native checkbox styled with the accent token. Native inputs keep
 * `check()`/`selectOption()` reliable in jsdom and browser tests.
 */
function Checkbox({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn(
        "size-4 shrink-0 cursor-pointer rounded-sm border border-input accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  )
}

export { Checkbox }
