import { Search } from "lucide-react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/**
 * Search input with the standard leading icon. The wrapper width and input
 * size stay overridable so existing toolbars keep their exact layout.
 */
export function SearchField({
  label,
  value,
  onChange,
  placeholder,
  className,
  inputClassName,
  iconClassName,
  as: Wrapper = "div",
  id,
  autoFocus,
  autoComplete,
  type,
  disabled,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  inputClassName?: string
  iconClassName?: string
  as?: "div" | "span"
  id?: string
  autoFocus?: boolean
  autoComplete?: string
  type?: "text" | "search"
  disabled?: boolean
}) {
  const content = (
    <>
      <Search
        className={cn(
          "pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground",
          iconClassName ?? "size-4",
        )}
        aria-hidden="true"
      />
      <Input
        id={id}
        aria-label={label}
        placeholder={placeholder}
        className={cn("pl-8", inputClassName)}
        value={value}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        type={type}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </>
  )
  const wrapperClassName = cn("relative w-full sm:max-w-xs", className)
  return Wrapper === "span" ? (
    <span className={wrapperClassName}>{content}</span>
  ) : (
    <div className={wrapperClassName}>{content}</div>
  )
}

/** Trailing list total: muted count plus a unit, or an em dash while unknown. */
export function TotalCount({
  total,
  suffix = "项",
  fallback,
  className,
}: {
  total: number | null | undefined
  suffix?: string
  fallback?: string
  className?: string
}) {
  const text = total == null ? (fallback ?? `— ${suffix}`) : `${total.toLocaleString()} ${suffix}`
  return <span className={cn("ml-auto text-xs text-muted-foreground", className)}>{text}</span>
}
