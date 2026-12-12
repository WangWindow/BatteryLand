import { ArrowRight, Check } from "lucide-react"
import { type ReactNode, useId } from "react"
import { cn } from "@/lib/utils"

/**
 * One lightweight "what to do next" surface: a short label, one sentence of
 * state or reason, and at most one primary action plus secondary actions.
 * It sits directly beside the content it explains and never navigates by
 * making the whole card clickable.
 */
export function NextStep({
  label = "下一步",
  title,
  children,
  actions,
  className,
}: {
  label?: string
  title: ReactNode
  children?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5",
        className,
      )}
    >
      <p id={headingId} className="flex items-center gap-1.5 text-xs font-medium text-primary">
        <ArrowRight className="size-3.5" aria-hidden="true" />
        {label}
      </p>
      <p className="text-sm font-medium text-foreground" role="status">
        {title}
      </p>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
      {actions && <div className="flex flex-wrap items-center gap-2 [&_a]:no-underline">{actions}</div>}
    </section>
  )
}

/**
 * The single-line variant for a completed action or an existing draft: no
 * "下一步" label, only the sentence and one optional inline action.
 */
export function NextStepInline({
  children,
  action,
  className,
}: {
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm",
        className,
      )}
    >
      <span className="min-w-0 flex-1 text-foreground">{children}</span>
      {action && <span className="flex shrink-0 flex-wrap items-center gap-2">{action}</span>}
    </div>
  )
}

export type JourneyStep = {
  label: string
  detail?: string
  status: "done" | "current" | "upcoming"
}

/**
 * The first-run journey. Up to three numbered steps, a reason line and the
 * one action that unblocks the current step. The cards are not interactive.
 */
export function NextStepJourney({
  title,
  caption,
  steps,
  reason,
  actions,
  className,
}: {
  title: string
  caption?: string
  steps: JourneyStep[]
  reason?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3.5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p id={headingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <ArrowRight className="size-3.5 text-primary" aria-hidden="true" />
          {title}
        </p>
        {caption && <p className="text-xs text-muted-foreground sm:ml-auto">{caption}</p>}
      </div>
      <ol className="grid gap-2.5 sm:grid-cols-3">
        {steps.map((step, index) => (
          <li
            key={step.label}
            aria-current={step.status === "current" ? "step" : undefined}
            className={cn(
              "flex min-w-0 items-center gap-2.5 rounded-md border bg-card px-2.5 py-2",
              step.status === "current" && "border-primary/40 bg-primary/5",
              step.status === "upcoming" && "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] tabular-nums",
                step.status === "done" && "border-success/30 bg-success/10 text-success",
                step.status === "current" && "border-primary bg-primary text-primary-foreground",
                step.status === "upcoming" && "border-border bg-background text-muted-foreground",
              )}
              aria-hidden="true"
            >
              {step.status === "done" ? <Check className="size-3" /> : index + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-medium leading-[1.35] break-words text-foreground">
                {step.label}
              </span>
              {step.detail && (
                <span className="mt-0.5 block text-[11px] leading-tight text-muted-foreground">
                  {step.detail}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {(reason || actions) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {reason && <p className="min-w-0 text-sm text-muted-foreground">{reason}</p>}
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
    </section>
  )
}
