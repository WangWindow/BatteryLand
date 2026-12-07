import { ArrowLeft } from "lucide-react"
import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { usePageTitle } from "@/components/common"
import { cn } from "@/lib/utils"

/**
 * Page root: `ui-root` plus the one vertical rhythm — every direct child
 * (header, notice, section, table) sits 24px apart.
 */
export function PageShell({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("ui-root flex min-w-0 flex-col gap-6", className)}>{children}</div>
}

/** Where a back link leads; `to` for routes, `onClick` for in-page views. */
export type BackTarget = { label: string; to?: string; onClick?: () => void }

/** `← 返回…` link with an explicit target, never history-based. */
export function BackLink({ label, to, onClick }: BackTarget) {
  const className =
    "inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
  const content = (
    <>
      <ArrowLeft className="size-4" aria-hidden="true" />
      {label}
    </>
  )
  return to ? (
    <Link to={to} className={className}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  )
}

/** Page title block: optional back link above, title, meta, description, actions. */
export function PageHeader({
  title,
  description,
  actions,
  back,
  meta,
}: {
  title: string
  description?: string
  actions?: ReactNode
  back?: BackTarget
  meta?: ReactNode
}) {
  usePageTitle(title)
  return (
    <header className="flex min-w-0 flex-col gap-2">
      {back && <BackLink {...back} />}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl leading-[1.2] font-semibold tracking-tight text-foreground">{title}</h1>
          {meta && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {meta}
            </div>
          )}
          {description && <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  )
}

/**
 * A page section: 16/600 heading row, then content 12px below. Without a
 * title it is a plain 12px cluster (toolbar, table, pager on list pages).
 * `id` lands on the heading and names the region via `aria-labelledby`.
 */
export function Section({
  id,
  title,
  description,
  actions,
  children,
  className,
}: {
  id?: string
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
}) {
  const heading = Boolean(title || description || actions)
  return (
    <section aria-labelledby={id} className={cn("flex min-w-0 flex-col gap-3", className)}>
      {heading && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && (
              <h2 id={id} className="text-base leading-[1.4] font-semibold text-foreground">
                {title}
              </h2>
            )}
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

/**
 * The one card: `rounded-lg border`, 16px body padding; sections that carry
 * actions get a `bg-muted/40` title band instead of a loose heading.
 */
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
  bodyClassName?: string
}) {
  const banded = Boolean(title || actions)
  return (
    <section className={cn("min-w-0 overflow-hidden rounded-lg border border-border", className)}>
      {banded && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border bg-muted/40 px-4 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-base leading-[1.4] font-semibold text-foreground">{title}</h2>}
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("min-w-0 p-4", bodyClassName)}>{children}</div>
    </section>
  )
}

/** One-row control strip: search, filters and a trailing count share `gap-3`. */
export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-wrap items-center gap-3", className)}>{children}</div>
}
