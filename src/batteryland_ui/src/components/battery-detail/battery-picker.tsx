import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { BatteryMedium, ChevronRight, Search } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { api } from "../../api/client"
import type { Battery, DataSource } from "../../api/types"
import { ErrorNotice } from "../common"
import { formatCount, stripPkl } from "./model"

type SortOrder = "name" | "label-asc" | "label-desc"

const PAGE_SIZE = 200

function sizeText(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return ""
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/**
 * Source + search + battery list. The same component serves the empty page and
 * the comparison-battery dialog so both pick batteries through one experience.
 */
export function BatteryPicker({
  sources,
  activeBatteryId,
  defaultSourceId,
  excludeBatteryId,
  labels = {},
  onSelect,
  variant = "page",
}: {
  sources: DataSource[]
  activeBatteryId?: string
  defaultSourceId?: string
  excludeBatteryId?: string
  labels?: Record<string, number | null | undefined>
  onSelect: (battery: Battery) => void
  variant?: "page" | "dialog"
}) {
  const available = useMemo(
    () =>
      sources
        .filter((source) => source.availability === "available")
        .sort((a, b) => a.name.localeCompare(b.name)),
    [sources],
  )
  const [sourceId, setSourceId] = useState<string>(defaultSourceId ?? "")
  const [search, setSearch] = useState("")
  const [sort, setSort] = useState<SortOrder>("name")
  const dialog = variant === "dialog"

  useEffect(() => {
    if (!sourceId || !available.some((source) => source.id === sourceId)) {
      setSourceId(
        defaultSourceId && available.some((source) => source.id === defaultSourceId)
          ? defaultSourceId
          : (available[0]?.id ?? ""),
      )
    }
  }, [available, defaultSourceId, sourceId])

  const batteries = useQuery({
    queryKey: ["battery-detail", "picker", sourceId, search],
    enabled: Boolean(sourceId),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const first = await api.batteries(
        { source_ids: [sourceId], q: search.trim(), page: 1, page_size: PAGE_SIZE },
        signal,
      )
      const items = [...first.items]
      const pages = Math.ceil(first.total / PAGE_SIZE)
      for (let page = 2; page <= pages; page++) {
        const next = await api.batteries(
          { source_ids: [sourceId], q: search.trim(), page, page_size: PAGE_SIZE },
          signal,
        )
        items.push(...next.items)
      }
      return { items, total: first.total }
    },
  })

  const rows = useMemo(() => {
    const items = (batteries.data?.items ?? []).filter((battery) => battery.id !== excludeBatteryId)
    const byName = [...items].sort((a, b) => a.file_name.localeCompare(b.file_name, "zh-CN"))
    if (sort === "name") return byName
    return byName.sort((left, right) => {
      const a = labels[left.id]
      const b = labels[right.id]
      if (a == null && b == null) return left.file_name.localeCompare(right.file_name, "zh-CN")
      if (a == null) return 1
      if (b == null) return -1
      return sort === "label-asc" ? a - b : b - a
    })
  }, [batteries.data, excludeBatteryId, labels, sort])
  const total = batteries.data?.total ?? 0

  const sourcePanel = (
    <div className={cn(dialog ? "flex flex-wrap items-end gap-3" : "flex flex-col gap-4")}>
      <div className={cn("flex flex-col gap-1.5", dialog && "min-w-40")}>
        <label htmlFor="battery-picker-source" className="text-xs font-medium text-muted-foreground">
          数据来源
        </label>
        <NativeSelect
          id="battery-picker-source"
          className={cn("w-full", dialog && "min-w-40")}
          value={sourceId}
          onChange={(event) => {
            setSourceId(event.target.value)
            setSearch("")
          }}
        >
          {available.map((item) => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.name}（{formatCount(item.available_battery_count)}）
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    </div>
  )

  const toolbar = (
    <div
      className={cn(
        "flex flex-wrap items-center gap-3",
        dialog ? "flex-1" : "border-b border-border px-4 py-3",
      )}
    >
      <div className={cn("relative w-full", dialog ? "min-w-48 flex-1" : "sm:max-w-xs")}>
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          aria-label="搜索电池文件"
          placeholder="搜索电池文件名…"
          className="pl-8"
          value={search}
          autoFocus={dialog}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <NativeSelect
        aria-label="电池排序"
        size="sm"
        value={sort}
        onChange={(event) => setSort(event.target.value as SortOrder)}
      >
        <NativeSelectOption value="name">按名称</NativeSelectOption>
        <NativeSelectOption value="label-asc">按 EOL 升序</NativeSelectOption>
        <NativeSelectOption value="label-desc">按 EOL 降序</NativeSelectOption>
      </NativeSelect>
      {sort !== "name" && (
        <span className="text-[11px] text-muted-foreground">仅已读取的电池有 EOL 标签</span>
      )}
      <span className="text-xs text-muted-foreground tabular-nums">
        {batteries.isFetching ? "读取中…" : `${formatCount(rows.length)} / ${formatCount(total)}`}
      </span>
    </div>
  )

  const list = (
    <div
      className={cn(
        "min-h-0 overflow-y-auto transition-opacity",
        dialog ? "max-h-[min(52dvh,460px)]" : "max-h-[min(58dvh,680px)]",
        batteries.isPlaceholderData && "opacity-60",
      )}
      aria-busy={batteries.isFetching}
    >
      <span className="sr-only" role="status">
        {batteries.isFetching ? "正在读取电池列表" : `共 ${formatCount(rows.length)} 个电池文件`}
      </span>
      <ErrorNotice error={batteries.error} />
      {batteries.isPending ? (
        <div className="flex flex-col gap-2 p-3" role="status" aria-label="正在读取电池列表">
          {["a", "b", "c", "d", "e", "f"].map((key) => (
            <Skeleton key={key} className="h-12 w-full bg-foreground/10" />
          ))}
        </div>
      ) : !rows.length ? (
        <div className="flex flex-col items-center justify-center gap-1 px-6 py-12 text-center">
          <p className="text-sm font-medium">{search ? "没有匹配的电池文件" : "这个来源还没有电池文件"}</p>
          <p className="text-xs text-muted-foreground">
            {search ? "尝试缩短关键词或切换数据来源。" : "目录扫描完成后会显示在这里。"}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {rows.map((battery) => {
            const active = battery.id === activeBatteryId
            const label = labels[battery.id]
            return (
              <button
                key={battery.id}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(battery)}
                className={cn(
                  "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors",
                  active ? "bg-accent/70" : "hover:bg-muted/50",
                )}
              >
                <BatteryMedium
                  className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium" title={battery.file_name}>
                    {stripPkl(battery.file_name)}
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                    {label != null && <span className="tabular-nums">EOL {formatCount(label)}</span>}
                    {label != null && sizeText(battery.file_size_bytes) && <span aria-hidden="true">·</span>}
                    {sizeText(battery.file_size_bytes) && <span>{sizeText(battery.file_size_bytes)}</span>}
                  </span>
                </span>
                {active ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                    <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                    当前
                  </span>
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  if (dialog) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          {sourcePanel}
          {toolbar}
        </div>
        <div className="overflow-hidden rounded-lg border border-border">{list}</div>
      </div>
    )
  }

  return (
    <section
      className="grid overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-[260px_minmax(0,1fr)]"
      aria-label="选择电池"
    >
      <div className="flex flex-col gap-4 border-b border-border bg-muted/20 p-4 lg:border-r lg:border-b-0">
        {sourcePanel}
        <div className="border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
          从来源中选择电池文件；详情按需读取，不会预先分析整个目录。
        </div>
      </div>
      <div className="flex min-w-0 flex-col">
        {toolbar}
        {list}
      </div>
    </section>
  )
}
