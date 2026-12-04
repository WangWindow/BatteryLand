import { ChartLine, ChevronDown, CircleAlert, Eye, Loader2, X } from "lucide-react"
import { useEffect, useRef } from "react"
import { SectionHeader } from "@/components/battery-detail/panel"
import { ErrorNotice, StateTag } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import {
  type Classification,
  displayName,
  type FailureEntry,
  formatNumber,
  MAX_SELECTED,
  type TrajectoryItem,
} from "./model"

function BatteryState({ item }: { item: TrajectoryItem | undefined }) {
  if (!item || item.status === "ready") return null
  const failed = item.status === "failed" || item.status === "missing"
  return (
    <span title={failed ? (item.reason ?? undefined) : undefined} className="shrink-0">
      <StateTag state={failed ? "failed" : item.status} />
    </span>
  )
}

export function SelectedPanel({
  selected,
  colorOf,
  statuses,
  failures,
  loading,
  cancelled,
  dirty,
  focusId,
  error,
  onRemove,
  onClear,
  onDraw,
  onCancel,
  onFocus,
}: {
  selected: Classification[]
  colorOf: (id: string) => string
  statuses: Record<string, TrajectoryItem>
  failures: FailureEntry[]
  loading: boolean
  cancelled: boolean
  dirty: boolean
  focusId: string | null
  error: Error | null
  onRemove: (id: string) => void
  onClear: () => void
  onDraw: () => void
  onCancel: () => void
  onFocus: (id: string) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const previousCount = useRef(selected.length)

  useEffect(() => {
    if (selected.length > previousCount.current && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
    previousCount.current = selected.length
  }, [selected.length])

  return (
    <section className="rounded-lg border border-border bg-card" aria-labelledby="selected-title">
      <div className="border-b border-border px-4 py-3">
        <SectionHeader
          id="selected-title"
          title="已选电池"
          description="选中后绘制；读取失败的文件会列出原因。"
        />
      </div>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            已选 <strong className="font-medium text-foreground tabular-nums">{selected.length}</strong> 块
            {selected.length >= MAX_SELECTED && <span className="text-warning"> · 已达上限</span>}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={loading || !selected.length}
            onClick={onClear}
          >
            清空已选
          </Button>
        </div>

        <div ref={listRef} className="max-h-72 overflow-y-auto rounded-lg border border-border">
          {selected.length ? (
            selected.map((row) => {
              const item = statuses[row.battery_id]
              const focused = focusId === row.battery_id
              return (
                <div
                  key={row.battery_id}
                  className="flex items-center gap-2.5 border-b border-border px-3 py-2 last:border-b-0"
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: colorOf(row.battery_id) }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium" title={row.file_name}>
                      {row.source_name} / {displayName(row.file_name)}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {row.categories.cathode} · {row.categories.form_factor} ·{" "}
                      {row.label == null ? "无原有寿命标签" : `寿命标签 ${formatNumber(row.label, 0)}`}
                    </p>
                  </div>
                  <BatteryState item={item} />
                  <Button
                    variant={focused ? "secondary" : "ghost"}
                    size="icon-sm"
                    className={cn("shrink-0", !focused && "text-muted-foreground")}
                    aria-label={`${focused ? "取消突出" : "突出显示"} ${row.source_name} / ${displayName(row.file_name)} 曲线`}
                    aria-pressed={focused}
                    title={focused ? "取消突出显示" : "突出显示曲线"}
                    onClick={() => onFocus(row.battery_id)}
                  >
                    <Eye aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0 text-muted-foreground"
                    aria-label={`移除 ${row.source_name} / ${displayName(row.file_name)}`}
                    title="移除"
                    disabled={loading}
                    onClick={() => onRemove(row.battery_id)}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
              )
            })
          ) : (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">尚未选择电池。</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={loading || !selected.length} onClick={onDraw}>
            {loading ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <ChartLine aria-hidden="true" />
            )}
            绘制曲线
          </Button>
          {loading && (
            <Button variant="outline" onClick={onCancel}>
              停止读取
            </Button>
          )}
        </div>

        {!loading && cancelled && !error && (
          <p className="text-xs text-muted-foreground">已停止读取；保留已返回的曲线。</p>
        )}
        {!loading && dirty && <p className="text-xs text-warning">选择已更改，请重新绘制曲线。</p>}

        <ErrorNotice error={error} />

        {failures.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="group -ml-2 text-destructive">
                <CircleAlert aria-hidden="true" />
                读取失败 {failures.length} 块
                <ChevronDown
                  className="transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden="true"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="mt-1 flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-3 text-xs">
                {failures.map((failure) => (
                  <li key={failure.id} className="break-words">
                    <span className="font-medium">{failure.label}</span>
                    <span className="text-muted-foreground">：{failure.message}</span>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </section>
  )
}
