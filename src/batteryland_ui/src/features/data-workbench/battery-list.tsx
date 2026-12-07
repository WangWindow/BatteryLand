import { ArrowLeft, ArrowRight, Check, Folder, Info, LayoutGrid, List, type LucideIcon } from "lucide-react"
import { Link } from "react-router-dom"
import type { Battery, DataSource } from "@/api/types"
import { Empty, Loading, Pager } from "@/components/common"
import { IndeterminateCheckbox } from "@/components/indeterminate-checkbox"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { display } from "@/lib/format"
import { includes, type Selection } from "@/lib/selection"
import { cn } from "@/lib/utils"
import { type BatteryViewMode, metadataValue } from "./model"
import { useBatteryDrag } from "./use-battery-drag"

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string; icon: LucideIcon }[]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => {
        const Icon = option.icon
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {option.label}
          </button>
        )
      })}
    </fieldset>
  )
}

/** Battery files inside one physical dataset, as cards or as a sortable table. */
export function BatteryList({
  source,
  batteries,
  total,
  pending,
  fetching,
  placeholder,
  selection,
  view,
  onViewChange,
  search,
  onSearchChange,
  page,
  onPageChange,
  onToggle,
  onSelectRange,
  onSetWholeSource,
  onOpenDetail,
  onClose,
}: {
  source: DataSource
  batteries: Battery[]
  total: number
  pending: boolean
  fetching: boolean
  placeholder: boolean
  selection: Selection
  view: BatteryViewMode
  onViewChange: (view: BatteryViewMode) => void
  search: string
  onSearchChange: (value: string) => void
  page: number
  onPageChange: (page: number) => void
  onToggle: (battery: Battery, selected?: boolean) => void
  onSelectRange: (first: number, last: number) => void
  onSetWholeSource: (source: DataSource, checked: boolean) => void
  onOpenDetail: (id: string) => void
  onClose: () => void
}) {
  const drag = useBatteryDrag(source.id, onSelectRange, (battery) => onToggle(battery))
  const pageSelected = batteries.length > 0 && batteries.every((battery) => includes(selection, battery))
  const pageIndeterminate = !pageSelected && batteries.some((battery) => includes(selection, battery))

  return (
    <section className="flex flex-col gap-4" aria-label={`${source.name} 电池文件`}>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden="true" />
          所有物理数据集
        </Button>
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate font-medium">{source.name}</span>
        </span>
        <label
          htmlFor="select-whole-source"
          className="ml-auto flex items-center gap-2 text-xs text-muted-foreground"
        >
          <IndeterminateCheckbox
            id="select-whole-source"
            label={`选择整个 ${source.name}`}
            checked={Boolean(
              selection[source.id]?.include_all && !selection[source.id]?.excluded_battery_ids?.length,
            )}
            indeterminate={
              Boolean(selection[source.id]) &&
              !(selection[source.id]?.include_all && !selection[source.id]?.excluded_battery_ids?.length)
            }
            onChange={(checked) => onSetWholeSource(source, checked)}
          />
          选择整个数据集（{source.available_battery_count.toLocaleString()}）
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          label="搜索电池文件"
          iconClassName="size-3.5"
          placeholder="在当前数据集中搜索文件名…"
          value={search}
          onChange={(value) => {
            onSearchChange(value)
            onPageChange(1)
          }}
        />
        <label
          htmlFor="select-current-page"
          className="flex items-center gap-2 text-xs text-muted-foreground"
        >
          <IndeterminateCheckbox
            id="select-current-page"
            label="选择当前页电池"
            checked={pageSelected}
            indeterminate={pageIndeterminate}
            onChange={(checked) => {
              for (const battery of batteries) onToggle(battery, checked)
            }}
          />
          选择本页
        </label>
        <div className="ml-auto">
          <Segmented
            label="电池视图"
            value={view}
            onChange={onViewChange}
            options={[
              { value: "cloud", label: "云视图", icon: LayoutGrid },
              { value: "list", label: "列表", icon: List },
            ]}
          />
        </div>
      </div>
      {pending ? (
        <Loading />
      ) : !batteries.length ? (
        <Empty title={search ? "没有匹配的电池文件" : "这个数据集还没有可用电池文件"}>
          {search && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onSearchChange("")
                onPageChange(1)
              }}
            >
              清除搜索
            </Button>
          )}
        </Empty>
      ) : (
        <section
          aria-busy={fetching}
          className={cn("flex flex-col gap-3 transition-opacity", placeholder && "opacity-60")}
        >
          {view === "cloud" ? (
            <section
              className={cn("grid gap-2 select-none sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4")}
              aria-label="电池文件"
            >
              {batteries.map((battery, index) => {
                const selected = includes(selection, battery)
                return (
                  <div
                    key={battery.id}
                    className={cn(
                      "relative rounded-lg border transition-colors",
                      selected ? "border-primary/50 bg-primary/5" : "border-border bg-card hover:bg-muted/40",
                    )}
                  >
                    <button
                      type="button"
                      className="flex w-full items-start gap-2.5 rounded-lg p-2.5 pr-8 text-left"
                      aria-label={`${selected ? "取消选择" : "选择"} ${battery.file_name}`}
                      aria-pressed={selected}
                      onPointerDown={(event) => drag.startDrag(event, index)}
                      onPointerEnter={(event) => drag.enterDrag(event, index)}
                      onPointerUp={drag.finishDrag}
                      onPointerCancel={drag.finishDrag}
                      onClick={() => drag.handleClick(battery)}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-px flex size-4 shrink-0 items-center justify-center rounded border",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-input bg-background text-transparent",
                        )}
                      >
                        <Check className="size-3" strokeWidth={3} />
                      </span>
                      <span className="min-w-0 text-[13px] leading-snug font-medium break-all">
                        {battery.file_name}
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="absolute top-1.5 right-1.5 text-muted-foreground"
                      aria-label={`查看 ${battery.file_name} 的详细信息`}
                      title="查看电池统计特征"
                      onClick={() => onOpenDetail(battery.id)}
                    >
                      <Info aria-hidden="true" />
                    </Button>
                    <div className="flex justify-end border-t border-border/60 px-2.5 py-1">
                      <Link
                        to={`/battery-detail?battery=${encodeURIComponent(battery.id)}`}
                        className="inline-flex items-center gap-1 rounded text-[11px] font-medium text-muted-foreground transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        查看详情
                        <ArrowRight className="size-3" aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                )
              })}
            </section>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-12">
                      <span className="sr-only">选择</span>
                    </TableHead>
                    <TableHead>电池文件</TableHead>
                    <TableHead>化学体系</TableHead>
                    <TableHead numeric>容量</TableHead>
                    <TableHead numeric>温度</TableHead>
                    <TableHead className="w-24">
                      <span className="sr-only">信息</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {batteries.map((battery) => (
                    <TableRow key={battery.id}>
                      <TableCell>
                        <Checkbox
                          aria-label={`选择 ${battery.file_name}`}
                          checked={includes(selection, battery)}
                          onChange={(event) => onToggle(battery, event.target.checked)}
                        />
                      </TableCell>
                      <TableCell className="font-mono text-xs">{battery.file_name}</TableCell>
                      <TableCell>{display(battery.metadata.chemistry)}</TableCell>
                      <TableCell numeric>
                        {metadataValue(battery.metadata.nominal_capacity_ah, "Ah")}
                      </TableCell>
                      <TableCell numeric>{metadataValue(battery.metadata.temperature_c, "°C")}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="sm" onClick={() => onOpenDetail(battery.id)}>
                            统计特征
                          </Button>
                          <Button variant="ghost" size="sm" asChild>
                            <Link to={`/battery-detail?battery=${encodeURIComponent(battery.id)}`}>
                              查看详情
                              <ArrowRight aria-hidden="true" />
                            </Link>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {total > 120 && <Pager page={page} size={120} total={total} onChange={onPageChange} />}
          <p className="text-xs text-muted-foreground">
            点击文件切换选择；按住鼠标左键滑过文件，可连续批量选择。
          </p>
        </section>
      )}
    </section>
  )
}
