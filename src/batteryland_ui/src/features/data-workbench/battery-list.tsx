import { ChevronRight, Folder, Info, LayoutGrid, List, type LucideIcon } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { Link } from "react-router-dom"
import type { Battery, DataSource } from "@/api/types"
import { Empty, Loading, Modal, Pager } from "@/components/common"
import { IndeterminateCheckbox } from "@/components/indeterminate-checkbox"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { display } from "@/lib/format"
import { includes, type Selection } from "@/lib/selection"
import { cn } from "@/lib/utils"
import { FileGrid } from "./file-grid"
import { BatteryFileIcon, FileTile } from "./file-tile"
import { type BatteryViewMode, metadataValue, selectionItemCount } from "./model"

const BatteryDetailView = lazy(() => import("@/features/battery-detail/detail-view"))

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

/** Opening a file previews it without changing the selection or leaving the folder. */
export function BatteryList({
  source,
  batteries,
  total,
  pending,
  fetching,
  selection,
  view,
  onViewChange,
  search,
  onSearchChange,
  page,
  onPageChange,
  onToggle,
  onSelectFiles,
  onSetWholeSource,
  onOpenDetail,
  onClose,
}: {
  source: DataSource
  batteries: Battery[]
  total: number
  pending: boolean
  fetching: boolean
  selection: Selection
  view: BatteryViewMode
  onViewChange: (view: BatteryViewMode) => void
  search: string
  onSearchChange: (value: string) => void
  page: number
  onPageChange: (page: number) => void
  onToggle: (battery: Battery, selected?: boolean) => void
  onSelectFiles: (ids: ReadonlySet<string>, checked: boolean) => void
  onSetWholeSource: (source: DataSource, checked: boolean) => void
  onOpenDetail: (id: string) => void
  onClose: () => void
}) {
  const [preview, setPreview] = useState<Battery | null>(null)
  const sourceSelection = selection[source.id]
  const available = source.available_battery_count
  const selectedCount = sourceSelection ? selectionItemCount(sourceSelection, available) : 0
  const pageSelected = batteries.length > 0 && batteries.every((battery) => includes(selection, battery))
  const pageIndeterminate = !pageSelected && batteries.some((battery) => includes(selection, battery))

  return (
    <section className="flex flex-col gap-4" aria-label={`${source.name} 电池文件`}>
      <div className="flex flex-wrap items-center gap-3">
        <nav aria-label="文件夹路径" className="flex min-w-0 items-center gap-1.5 text-sm">
          <Button variant="ghost" size="sm" onClick={onClose}>
            <Folder data-icon="inline-start" aria-hidden="true" />
            全部文件夹
          </Button>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span aria-current="page" className="truncate font-medium">
            {source.name}
          </span>
        </nav>
        <label
          htmlFor="select-whole-source"
          className="ml-auto flex items-center gap-2 text-xs text-muted-foreground"
        >
          <IndeterminateCheckbox
            id="select-whole-source"
            label={`选择整个 ${source.name}`}
            checked={available > 0 && selectedCount === available}
            indeterminate={selectedCount > 0 && selectedCount < available}
            disabled={available === 0}
            onChange={(checked) => onSetWholeSource(source, checked)}
          />
          全选文件夹（{available.toLocaleString()}）
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          label="搜索电池文件"
          iconClassName="size-3.5"
          placeholder="搜索电池文件…"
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
            disabled={!batteries.length}
            onChange={(checked) => onSelectFiles(new Set(batteries.map((battery) => battery.id)), checked)}
          />
          选择本页
        </label>
        <div className="ml-auto">
          <Segmented
            label="电池视图"
            value={view}
            onChange={onViewChange}
            options={[
              { value: "grid", label: "图标", icon: LayoutGrid },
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
        <section aria-busy={fetching} className="flex flex-col gap-3">
          {view === "grid" ? (
            <FileGrid
              label="电池文件"
              className="-mx-4 pointer-fine:max-h-[max(22rem,calc(100dvh-19rem))]"
              onSelect={onSelectFiles}
            >
              {batteries.map((battery) => {
                const selected = includes(selection, battery)
                return (
                  <FileTile
                    key={battery.id}
                    id={battery.id}
                    selected={selected}
                    checkbox={
                      <Checkbox
                        aria-label={`选择 ${battery.file_name}`}
                        checked={selected}
                        onChange={(event) => onToggle(battery, event.target.checked)}
                      />
                    }
                  >
                    <button
                      type="button"
                      className="flex w-full flex-col items-center gap-2 rounded-lg px-2 py-3 focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`预览 ${battery.file_name}`}
                      aria-haspopup="dialog"
                      title={battery.file_name}
                      onClick={() => setPreview(battery)}
                    >
                      <BatteryFileIcon />
                      <span className="line-clamp-2 text-[13px] leading-snug text-balance break-all">
                        {battery.file_name}
                      </span>
                    </button>
                    <Button
                      data-no-marquee
                      variant="ghost"
                      size="icon-xs"
                      className="absolute top-1 right-1 pointer-fine:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                      aria-label={`查看 ${battery.file_name} 的统计特征`}
                      title="查看电池统计特征"
                      onClick={() => onOpenDetail(battery.id)}
                    >
                      <Info aria-hidden="true" />
                    </Button>
                  </FileTile>
                )
              })}
            </FileGrid>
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
                      <TableCell>
                        <button
                          type="button"
                          className="font-mono text-xs hover:underline"
                          aria-label={`预览 ${battery.file_name}`}
                          aria-haspopup="dialog"
                          onClick={() => setPreview(battery)}
                        >
                          {battery.file_name}
                        </button>
                      </TableCell>
                      <TableCell>{display(battery.metadata.chemistry)}</TableCell>
                      <TableCell numeric>
                        {metadataValue(battery.metadata.nominal_capacity_ah, "Ah")}
                      </TableCell>
                      <TableCell numeric>{metadataValue(battery.metadata.temperature_c, "°C")}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" onClick={() => onOpenDetail(battery.id)}>
                          统计特征
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {total > 120 && <Pager page={page} size={120} total={total} onChange={onPageChange} />}
        </section>
      )}
      {preview && (
        <Modal title={preview.file_name} onClose={() => setPreview(null)} extraWide>
          <Link
            className="self-end text-xs text-info hover:underline"
            to={`/battery-detail?battery=${encodeURIComponent(preview.id)}`}
          >
            打开详情页
          </Link>
          <Suspense fallback={<Loading label="正在加载电池详情" />}>
            <BatteryDetailView batteryId={preview.id} />
          </Suspense>
        </Modal>
      )}
    </section>
  )
}
