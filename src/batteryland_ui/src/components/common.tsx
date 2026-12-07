import { AlertCircle, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react"
import { type ReactNode, useEffect } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { EmptyContent, EmptyHeader, Empty as EmptyState, EmptyTitle } from "@/components/ui/empty"
import { cn } from "@/lib/utils"

/** Sets the browser tab title for the current page: "页面名 · BatteryLand". */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · BatteryLand` : "BatteryLand"
  }, [title])
}

/** Shared statistic block: a 12px label above a 24px semibold tabular value. */
export function StatCard({ label, value, unit }: { label: ReactNode; value: ReactNode; unit?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="text-2xl leading-tight font-semibold tabular-nums">{value}</span>
        {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
      </div>
    </div>
  )
}

/** Inline error surface. Renders nothing when there is no error. */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null
  const message = error instanceof Error ? error.message : String(error)
  return (
    <Alert variant="destructive" className="my-3">
      <AlertCircle aria-hidden="true" />
      {onRetry ? (
        <AlertDescription className="text-current">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">{message}</span>
            <Button variant="outline" size="xs" onClick={onRetry}>
              重试
            </Button>
          </div>
        </AlertDescription>
      ) : (
        <AlertDescription className="text-current">{message}</AlertDescription>
      )}
    </Alert>
  )
}

/** Centered page or section loading state. */
export function Loading({ label = "正在加载" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      {label}
    </div>
  )
}

/** Empty result surface with an optional call to action. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <EmptyState className="rounded-lg border border-dashed border-border bg-muted/20 px-6 py-14">
      <EmptyHeader>
        <EmptyTitle className="text-base text-foreground">{title}</EmptyTitle>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </EmptyState>
  )
}

/** Modal wrapper with the same contract as the previous dialog component. */
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  extraWide = false,
  footer,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  extraWide?: boolean
  footer?: ReactNode
}) {
  const width = extraWide ? "sm:max-w-[min(1400px,96vw)]" : wide ? "sm:max-w-[880px]" : "sm:max-w-[640px]"
  // Portals render outside the page root. Mark dialogs opened from migrated pages
  // so legacy element styles scoped to unmigrated content do not leak in.
  const isolated = typeof document !== "undefined" && Boolean(document.querySelector(".ui-root"))
  useEffect(() => {
    // Legacy dialogs kept the page readable to assistive technology. Radix marks
    // the app root aria-hidden, so restore it for unmigrated pages only.
    if (isolated) return
    const timer = window.setTimeout(() => document.getElementById("root")?.removeAttribute("aria-hidden"))
    return () => window.clearTimeout(timer)
  }, [isolated])
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn("flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0", width, isolated && "ui-root")}
      >
        <DialogHeader
          className={cn("shrink-0 gap-0 border-b border-border px-5 py-3.5", footer ? "pr-5" : "pr-12")}
        >
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
        </DialogHeader>
        {!footer && (
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" className="absolute top-3 right-3" aria-label="关闭">
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">{children}</div>
        {footer && (
          <DialogFooter className="mx-0 mb-0 flex flex-row flex-wrap justify-end gap-2 rounded-none border-t border-border bg-muted/40 px-5 py-3">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Compact pagination summary and controls. */
export function Pager({
  page,
  size,
  total,
  onChange,
}: {
  page: number
  size: number
  total: number
  onChange: (page: number) => void
}) {
  const last = Math.max(1, Math.ceil(total / size))
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
      <span>
        {total.toLocaleString()} 项 · 第 {page} / {last} 页
      </span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          <ChevronLeft aria-hidden="true" />
          上一页
        </Button>
        <Button size="sm" variant="outline" disabled={page >= last} onClick={() => onChange(page + 1)}>
          下一页
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

/** Two-column label/value grid for metadata. */
export function Details({ values }: { values: Record<string, unknown> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2">
      {Object.entries(values).map(([key, value]) => (
        <div key={key} className="min-w-0">
          <dt className="mb-1 text-xs text-muted-foreground">{key}</dt>
          <dd className="text-[13px] break-words">
            {value === undefined || value === null ? "—" : String(value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export const stateName: Record<string, string> = {
  draft: "待提交",
  queued: "排队中",
  starting: "启动中",
  running: "运行中",
  stopping: "正在停止",
  pausing: "正在暂停",
  paused: "已暂停",
  stopped: "已停止",
  cancelled: "已取消",
  succeeded: "已完成",
  failed: "失败",
  needs_reconciliation: "需要检查",
  unregistered: "未登记",
  installed: "已安装",
  enabled: "已启用",
  disabled: "已停用",
  error: "错误",
  verified: "通过",
  verification_warning: "有警告",
  verification_failed: "未通过",
}

const stateStyle: Record<string, string> = {
  draft: "border-border bg-muted text-muted-foreground",
  queued: "border-warning/30 bg-warning/10 text-warning",
  starting: "border-warning/30 bg-warning/10 text-warning",
  running: "border-info/30 bg-info/10 text-info",
  stopping: "border-info/30 bg-info/10 text-info",
  pausing: "border-info/30 bg-info/10 text-info",
  paused: "border-border bg-muted text-muted-foreground",
  stopped: "border-border bg-muted text-muted-foreground",
  cancelled: "border-border bg-muted text-muted-foreground",
  succeeded: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  needs_reconciliation: "border-warning/30 bg-warning/10 text-warning",
  unregistered: "border-warning/30 bg-warning/10 text-warning",
  installed: "border-border bg-muted text-muted-foreground",
  enabled: "border-success/30 bg-success/10 text-success",
  disabled: "border-border bg-muted text-muted-foreground",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
  verified: "border-success/30 bg-success/10 text-success",
  verification_warning: "border-warning/30 bg-warning/10 text-warning",
  verification_failed: "border-destructive/30 bg-destructive/10 text-destructive",
}

/** Compact text badge for experiment and job states. */
export function StateTag({ state }: { state: string }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-5 rounded-full px-2 text-[11px] font-medium",
        stateStyle[state] ?? "border-border bg-muted text-muted-foreground",
      )}
    >
      {stateName[state] ?? state}
    </Badge>
  )
}
