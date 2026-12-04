import { Loader2 } from "lucide-react"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export function SectionHeader({
  id,
  title,
  description,
  actions,
}: {
  id: string
  title: string
  description?: string
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  )
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabledValues = [],
}: {
  label: string
  value: T
  options: { value: T; label: string; title?: string }[]
  onChange: (value: T) => void
  disabledValues?: T[]
}) {
  return (
    <fieldset className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => {
        const active = option.value === value
        const disabled = disabledValues.includes(option.value)
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            aria-label={option.title ?? option.label}
            title={option.title}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        )
      })}
    </fieldset>
  )
}

export function PendingBlock({ label, className }: { label: string; className?: string }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center gap-2 text-sm text-muted-foreground",
        className ?? "h-[240px]",
      )}
      role="status"
    >
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      {label}
    </div>
  )
}
