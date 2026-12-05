import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Folder,
  Info,
  LayoutGrid,
  List,
  Loader2,
  type LucideIcon,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react"
import {
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Link, useNavigate } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { api } from "../api/client"
import type { Battery, DataSource, Schema } from "../api/types"
import { type DatasetDescriptionIndex, findDatasetDescription } from "../lib/dataset-roots"
import { date, display, metadataNames, number } from "../lib/format"
import { batterySelection, countSelection, includes, type Selection, sourceSelection } from "../lib/selection"
import { Details, Empty, ErrorNotice, Loading, Modal, Pager } from "./common"

type ViewMode = "physical" | "logical"

const checkboxClass =
  "size-4 shrink-0 cursor-pointer rounded-sm border border-input accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"

function metadataValue(value: unknown, unit: string): string {
  return typeof value === "number" ? `${number(value)} ${unit}` : "—"
}

/** Native checkbox that can render the third (indeterminate) state. */
export function IndeterminateCheckbox({
  id,
  label,
  checked,
  indeterminate = false,
  disabled,
  onChange,
}: {
  id?: string
  label: string
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      id={id}
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      className={checkboxClass}
    />
  )
}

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

/** Compact availability badge shared with the split member table. */
export function AvailabilityTag({ availability }: { availability: string }) {
  const config =
    availability === "available"
      ? { label: "可用", className: "border-success/30 bg-success/10 text-success" }
      : availability === "missing"
        ? { label: "文件不存在", className: "border-destructive/30 bg-destructive/10 text-destructive" }
        : {
            label: `状态异常 · ${availability}`,
            className: "border-warning/30 bg-warning/10 text-warning",
          }
  return (
    <Badge
      variant="outline"
      className={cn("h-5 rounded-full px-2 text-[11px] font-medium", config.className)}
    >
      {config.label}
    </Badge>
  )
}

export function BatteryExplorer({
  selection,
  setSelection,
  allowLogicalDataset = true,
  createSplitPath = "/data?view=datasets&create=1&from_selection=1",
  onContinue,
  datasetDescriptions,
}: {
  selection: Selection
  setSelection: Dispatch<SetStateAction<Selection>>
  allowLogicalDataset?: boolean
  createSplitPath?: string | null
  onContinue?: () => void
  datasetDescriptions?: DatasetDescriptionIndex
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [mode, setMode] = useState<ViewMode>("physical")
  const [openSourceId, setOpenSourceId] = useState<string | null>(null)
  const [folderSearch, setFolderSearch] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [view, setView] = useState<"cloud" | "list">("cloud")
  const [detail, setDetail] = useState<string | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [cartPage, setCartPage] = useState(1)
  const [createOpen, setCreateOpen] = useState(false)
  const [createdName, setCreatedName] = useState<string | null>(null)
  const [datasetDetail, setDatasetDetail] = useState<string | null>(null)
  const [datasetName, setDatasetName] = useState("")
  const [datasetDescription, setDatasetDescription] = useState("")
  const [deleteTarget, setDeleteTarget] = useState<Schema["LogicalDataset"] | null>(null)
  const [dragged, setDragged] = useState(false)
  const drag = useRef<{ sourceId: string; startIndex: number; moved: boolean } | null>(null)
  const pendingDragClick = useRef(false)
  const lastCompletedCatalog = useRef<string | null>(null)

  const scanQuery = useQuery({
    queryKey: ["catalog-status"],
    queryFn: ({ signal }) => api.catalogStatus(signal),
    // Poll while a scan runs; when idle, re-check on window focus instead of
    // spending a request every twenty seconds.
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1_500 : false),
    refetchOnWindowFocus: true,
  })
  const catalogRunning = scanQuery.data?.state === "running"
  const sourceQuery = useQuery({
    queryKey: ["sources"],
    queryFn: ({ signal }) => api.sources(signal),
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  const sources = sourceQuery.data?.items ?? []
  const openSource = sources.find((source) => source.id === openSourceId) ?? null
  const selectedCount = countSelection(selection, sources)
  const selectionRows = useMemo(
    () => Object.values(selection).sort((left, right) => left.source_id.localeCompare(right.source_id)),
    [selection],
  )
  const selectionBody = useMemo<Schema["PreviewWrite"]>(
    () => ({ source_selections: selectionRows }),
    [selectionRows],
  )
  const selectionKey = JSON.stringify(selectionRows)

  const batteryQuery = useQuery({
    queryKey: ["batteries", openSourceId, search, page],
    enabled: mode === "physical" && openSourceId !== null,
    queryFn: ({ signal }) =>
      api.batteries(
        {
          source_ids: openSourceId ? [openSourceId] : [],
          availability: "available",
          q: search,
          page,
          page_size: 120,
        },
        signal,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  const batteries = batteryQuery.data?.items ?? []
  const logicalQuery = useQuery({
    queryKey: ["logical-datasets"],
    queryFn: ({ signal }) => api.logicalDatasets(1, signal),
    enabled: mode === "logical",
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  useEffect(() => {
    const status = scanQuery.data
    if (status?.state !== "ready") return
    const token = `${status.generation}:${status.completed_at ?? ""}`
    if (lastCompletedCatalog.current === token) return
    lastCompletedCatalog.current = token
    void client.invalidateQueries({ queryKey: ["sources"] })
    void client.invalidateQueries({ queryKey: ["batteries"] })
    void client.invalidateQueries({ queryKey: ["logical-datasets"] })
  }, [scanQuery.data, client])
  const cartPreview = useQuery({
    queryKey: ["selection-preview", selectionKey, cartPage],
    queryFn: ({ signal }) => api.selectionPreview(selectionBody, cartPage, signal),
    enabled: cartOpen && selectedCount > 0,
    placeholderData: keepPreviousData,
  })

  const createDataset = useMutation({
    mutationFn: () => {
      if (!datasetName.trim()) throw new Error("请填写逻辑数据集名称")
      return api.createLogicalDataset({
        name: datasetName.trim(),
        description: datasetDescription.trim(),
        source_selections: selectionRows,
      })
    },
    onSuccess: (dataset) => {
      client.invalidateQueries({ queryKey: ["logical-datasets"] })
      client.invalidateQueries({ queryKey: ["sources"] })
      setSelection({})
      setCreateOpen(false)
      setCartOpen(false)
      setDatasetName("")
      setDatasetDescription("")
      setCreatedName(dataset.name)
      setMode("logical")
    },
  })
  const deleteDataset = useMutation({
    mutationFn: (id: string) => api.deleteLogicalDataset(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["logical-datasets"] })
      setDeleteTarget(null)
    },
  })

  useEffect(() => {
    if (!sources.length) return
    setSelection((current) => {
      let changed = false
      const next = { ...current }
      for (const source of sources) {
        const item = next[source.id]
        if (item && item.expected_revision !== source.revision) {
          next[source.id] = { ...item, expected_revision: source.revision }
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [sources, setSelection])

  function toggleBattery(battery: Battery, selected = !includes(selection, battery)) {
    const source = sources.find((item) => item.id === battery.source_id)
    if (source) {
      setSelection((current) => batterySelection(current, battery, source, selected))
    }
  }

  function selectRange(first: number, last: number) {
    const start = Math.min(first, last)
    const end = Math.max(first, last)
    setSelection((current) =>
      batteries.slice(start, end + 1).reduce((next, battery) => {
        const source = sources.find((item) => item.id === battery.source_id)
        return source ? batterySelection(next, battery, source, true) : next
      }, current),
    )
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    if (event.pointerType !== "mouse" || event.button !== 0) return
    drag.current = { sourceId: openSourceId ?? "", startIndex: index, moved: false }
  }

  function enterDrag(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    const current = drag.current
    if (!current || event.buttons !== 1 || current.sourceId !== openSourceId) return
    if (current.startIndex !== index) {
      current.moved = true
      pendingDragClick.current = true
      setDragged(true)
      selectRange(current.startIndex, index)
    }
  }

  const finishDrag = useCallback(() => {
    if (drag.current?.moved) pendingDragClick.current = true
    drag.current = null
    setDragged(false)
  }, [])

  useEffect(() => {
    if (!dragged) return
    window.addEventListener("pointerup", finishDrag)
    window.addEventListener("pointercancel", finishDrag)
    return () => {
      window.removeEventListener("pointerup", finishDrag)
      window.removeEventListener("pointercancel", finishDrag)
    }
  }, [dragged, finishDrag])

  function handleBatteryClick(battery: Battery) {
    if (pendingDragClick.current) {
      pendingDragClick.current = false
      return
    }
    toggleBattery(battery)
  }

  function closeSource() {
    setOpenSourceId(null)
    setSearch("")
    setPage(1)
    drag.current = null
  }

  function setWholeSource(source: DataSource, checked: boolean) {
    setSelection((current) => sourceSelection(current, source, checked))
  }

  function clearSelection() {
    setSelection({})
    setCartPage(1)
  }

  const filteredSources = sources.filter((source) =>
    source.name.toLocaleLowerCase().includes(folderSearch.trim().toLocaleLowerCase()),
  )
  const pageSelected = batteries.length > 0 && batteries.every((battery) => includes(selection, battery))
  const pageIndeterminate = !pageSelected && batteries.some((battery) => includes(selection, battery))
  const selectionStatus = scanQuery.data?.state
  const isSyncing = selectionStatus === "running"

  useEffect(() => {
    if (cartOpen && selectedCount === 0) setCartOpen(false)
  }, [cartOpen, selectedCount])

  const cartBar =
    selectedCount > 0 ? (
      <SelectionCartBar
        count={selectedCount}
        sourceCount={selectionRows.length}
        onOpen={() => {
          setCartPage(1)
          setCartOpen(true)
        }}
        onClear={clearSelection}
        onCreateDataset={allowLogicalDataset ? () => setCreateOpen(true) : undefined}
        onCreateSplit={createSplitPath ? () => navigate(createSplitPath) : undefined}
        onContinue={onContinue}
      />
    ) : null

  const physicalPanel = (
    <div className="flex flex-col gap-4">
      {sourceQuery.isPending ? (
        <Loading />
      ) : openSource ? (
        <section className="flex flex-col gap-4" aria-label={`${openSource.name} 电池文件`}>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" onClick={closeSource}>
              <ArrowLeft aria-hidden="true" />
              所有物理数据集
            </Button>
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate font-medium">{openSource.name}</span>
            </span>
            <label
              htmlFor="select-whole-source"
              className="ml-auto flex items-center gap-2 text-xs text-muted-foreground"
            >
              <IndeterminateCheckbox
                id="select-whole-source"
                label={`选择整个 ${openSource.name}`}
                checked={Boolean(
                  selection[openSource.id]?.include_all &&
                    !selection[openSource.id]?.excluded_battery_ids?.length,
                )}
                indeterminate={
                  Boolean(selection[openSource.id]) &&
                  !(
                    selection[openSource.id]?.include_all &&
                    !selection[openSource.id]?.excluded_battery_ids?.length
                  )
                }
                onChange={(checked) => setWholeSource(openSource, checked)}
              />
              选择整个数据集（{openSource.available_battery_count.toLocaleString()}）
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:max-w-xs">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="搜索电池文件"
                placeholder="在当前数据集中搜索文件名…"
                className="pl-8"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
              />
            </div>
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
                  for (const battery of batteries) toggleBattery(battery, checked)
                }}
              />
              选择本页
            </label>
            <div className="ml-auto">
              <Segmented
                label="电池视图"
                value={view}
                onChange={setView}
                options={[
                  { value: "cloud", label: "云视图", icon: LayoutGrid },
                  { value: "list", label: "列表", icon: List },
                ]}
              />
            </div>
          </div>
          {batteryQuery.isPending ? (
            <Loading />
          ) : !batteries.length ? (
            <Empty title={search ? "没有匹配的电池文件" : "这个数据集还没有可用电池文件"}>
              {search && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearch("")
                    setPage(1)
                  }}
                >
                  清除搜索
                </Button>
              )}
            </Empty>
          ) : (
            <section
              aria-busy={batteryQuery.isFetching}
              className={cn(
                "flex flex-col gap-3 transition-opacity",
                batteryQuery.isPlaceholderData && "opacity-60",
              )}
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
                          selected
                            ? "border-primary/50 bg-primary/5"
                            : "border-border bg-card hover:bg-muted/40",
                        )}
                      >
                        <button
                          type="button"
                          className="flex w-full items-start gap-2.5 rounded-lg p-2.5 pr-8 text-left"
                          aria-label={`${selected ? "取消选择" : "选择"} ${battery.file_name}`}
                          aria-pressed={selected}
                          onPointerDown={(event) => startDrag(event, index)}
                          onPointerEnter={(event) => enterDrag(event, index)}
                          onPointerUp={finishDrag}
                          onPointerCancel={finishDrag}
                          onClick={() => handleBatteryClick(battery)}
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
                          onClick={() => setDetail(battery.id)}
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
                        <TableHead className="h-9 w-12 bg-muted/40 px-3 text-xs text-muted-foreground">
                          <span className="sr-only">选择</span>
                        </TableHead>
                        <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                          电池文件
                        </TableHead>
                        <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                          化学体系
                        </TableHead>
                        <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                          容量
                        </TableHead>
                        <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                          温度
                        </TableHead>
                        <TableHead className="h-9 w-24 bg-muted/40 px-3 text-xs text-muted-foreground">
                          <span className="sr-only">信息</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {batteries.map((battery) => (
                        <TableRow key={battery.id}>
                          <TableCell className="px-3 py-2">
                            <Checkbox
                              aria-label={`选择 ${battery.file_name}`}
                              checked={includes(selection, battery)}
                              onChange={(event) => toggleBattery(battery, event.target.checked)}
                            />
                          </TableCell>
                          <TableCell className="px-3 py-2 font-mono text-xs">{battery.file_name}</TableCell>
                          <TableCell className="px-3 py-2">{display(battery.metadata.chemistry)}</TableCell>
                          <TableCell className="px-3 py-2 tabular-nums">
                            {metadataValue(battery.metadata.nominal_capacity_ah, "Ah")}
                          </TableCell>
                          <TableCell className="px-3 py-2 tabular-nums">
                            {metadataValue(battery.metadata.temperature_c, "°C")}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-right">
                            <div className="flex justify-end gap-1">
                              <Button variant="ghost" size="sm" onClick={() => setDetail(battery.id)}>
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
              {(batteryQuery.data?.total ?? 0) > 120 && (
                <Pager page={page} size={120} total={batteryQuery.data?.total ?? 0} onChange={setPage} />
              )}
              <p className="text-xs text-muted-foreground">
                点击文件切换选择；按住鼠标左键滑过文件，可连续批量选择。
              </p>
            </section>
          )}
        </section>
      ) : (
        <section className="overflow-hidden rounded-lg border border-border" aria-label="物理数据集文件夹">
          <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/30 px-3 py-2.5">
            <div className="relative w-full sm:max-w-xs">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="搜索物理数据集"
                placeholder="搜索数据集文件夹…"
                className="pl-8"
                value={folderSearch}
                onChange={(event) => setFolderSearch(event.target.value)}
              />
            </div>
            <span className="text-xs text-muted-foreground">打开文件夹浏览电池；勾选可整目录选择。</span>
          </div>
          {filteredSources.length === 0 ? (
            <Empty title={sources.length ? "没有匹配的数据集文件夹" : "等待数据目录首次扫描"}>
              {sources.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  后端会在启动后自动扫描配置的数据目录，不需要手动导入。
                </p>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setFolderSearch("")}>
                  清除搜索
                </Button>
              )}
            </Empty>
          ) : (
            <div className="divide-y divide-border">
              {filteredSources.map((source) => {
                const selected = selection[source.id]
                const all = Boolean(selected?.include_all && !selected.excluded_battery_ids?.length)
                const description = findDatasetDescription(
                  datasetDescriptions,
                  [source.root_alias],
                  source.name,
                )
                return (
                  <div
                    className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40"
                    key={source.id}
                  >
                    <IndeterminateCheckbox
                      label={`选择整个 ${source.name}`}
                      checked={all}
                      indeterminate={Boolean(selected) && !all}
                      disabled={source.available_battery_count === 0}
                      onChange={(checked) => setWholeSource(source, checked)}
                    />
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <button
                      type="button"
                      className="dataset-folder-open group flex min-w-0 flex-1 flex-col items-start text-left"
                      onClick={() => setOpenSourceId(source.id)}
                    >
                      <span className="text-sm font-medium group-hover:text-primary">{source.name}</span>
                      {description && (
                        <span className="line-clamp-1 text-xs text-muted-foreground" title={description}>
                          {description}
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {source.available_battery_count.toLocaleString()} 个可用电池
                        {source.dataset_count > 0 && ` · ${source.dataset_count} 个数据集`}
                        {source.battery_count !== source.available_battery_count &&
                          ` · ${source.battery_count - source.available_battery_count} 个已移除`}
                        {source.availability !== "available" && " · 目录不可用"}
                      </span>
                    </button>
                    {selected && (
                      <span className="hidden text-xs text-muted-foreground sm:inline">
                        {selected.include_all
                          ? "已选择整个文件夹"
                          : `已选 ${selected.battery_ids?.length ?? 0} 项`}
                      </span>
                    )}
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
      {cartBar}
    </div>
  )

  const logicalPanel = (
    <div className="flex flex-col gap-4">
      <LogicalDatasetList
        query={logicalQuery}
        onOpen={setDatasetDetail}
        onDelete={setDeleteTarget}
        onCreateSplit={(dataset) =>
          navigate(`/splits?create=1&logical_dataset_id=${encodeURIComponent(dataset.id)}`)
        }
      />
      {cartBar}
    </div>
  )

  return (
    <div className="flex flex-col gap-4">
      <ErrorNotice error={sourceQuery.error ?? scanQuery.error ?? batteryQuery.error ?? logicalQuery.error} />
      {createdName && (
        <Alert className="border-success/30 bg-success/10 py-2 [&>svg]:text-success">
          <CircleCheck aria-hidden="true" />
          <AlertDescription className="flex items-start justify-between gap-3 text-success">
            <span>已保存逻辑数据集“{createdName}”，现在可以在逻辑数据集列表中查看。</span>
            <button
              type="button"
              aria-label="关闭提示"
              className="-m-1 shrink-0 rounded p-1 hover:bg-success/10"
              onClick={() => setCreatedName(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </AlertDescription>
        </Alert>
      )}
      {scanQuery.data && (
        <div className="flex items-start gap-1.5 text-xs text-muted-foreground" role="status">
          {isSyncing ? (
            <>
              <Loader2 className="mt-0.5 size-3.5 animate-spin" aria-hidden="true" />
              正在后台更新数据目录；目录浏览暂时显示最近一次已完成的索引。
            </>
          ) : scanQuery.data.state === "failed" ? (
            <>
              <CircleAlert className="mt-0.5 size-3.5 text-destructive" aria-hidden="true" />
              <span className="text-destructive">
                目录更新失败：{scanQuery.data.error ?? "未知错误"}。继续使用上次完成的索引。
              </span>
            </>
          ) : scanQuery.data.completed_at ? (
            `目录索引已就绪 · 更新于 ${date(scanQuery.data.completed_at)}`
          ) : (
            "等待后台首次扫描固定数据目录。"
          )}
        </div>
      )}
      {allowLogicalDataset ? (
        <Tabs value={mode} onValueChange={(value) => setMode(value as ViewMode)}>
          <TabsList variant="line" aria-label="数据集目录类型" className="mb-1">
            <TabsTrigger value="physical" className="px-2.5">
              物理数据集
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                {sources.length.toLocaleString()}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="logical" className="px-2.5">
              逻辑数据集
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                {logicalQuery.data?.total.toLocaleString() ?? "—"}
              </Badge>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="physical">{physicalPanel}</TabsContent>
          <TabsContent value="logical">{logicalPanel}</TabsContent>
        </Tabs>
      ) : (
        physicalPanel
      )}

      {cartOpen && (
        <Modal
          title={`选择篮 · ${selectedCount.toLocaleString()} 个电池`}
          onClose={() => setCartOpen(false)}
          wide
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <Button variant="outline" onClick={clearSelection}>
                清空选择
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => setCartOpen(false)}>
                  继续选择
                </Button>
                {allowLogicalDataset && <Button onClick={() => setCreateOpen(true)}>保存为逻辑数据集</Button>}
              </div>
            </div>
          }
        >
          <p className="text-sm text-muted-foreground">
            这是独立于文件夹的成员清单。保存后会固定当前成员 ID，并记录物理数据集版本。
          </p>
          <ErrorNotice error={cartPreview.error} />
          {cartPreview.isPending ? (
            <Loading />
          ) : (
            <>
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        电池文件
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        物理数据集
                      </TableHead>
                      <TableHead className="h-9 w-14 bg-muted/40 px-2">
                        <span className="sr-only">操作</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {cartPreview.data?.items.map((battery) => (
                      <TableRow key={battery.id}>
                        <TableCell className="px-3 py-2 font-mono text-xs" title={battery.file_name}>
                          {battery.file_name}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-xs text-muted-foreground">
                          {sources.find((item) => item.id === battery.source_id)?.name ??
                            battery.relative_key}
                        </TableCell>
                        <TableCell className="px-2 py-2 text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`移除 ${battery.file_name}`}
                            title="从选择篮移除"
                            onClick={() => toggleBattery(battery, false)}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {(cartPreview.data?.total ?? 0) > 40 && (
                <Pager
                  page={cartPage}
                  size={40}
                  total={cartPreview.data?.total ?? 0}
                  onChange={setCartPage}
                />
              )}
            </>
          )}
        </Modal>
      )}

      {createOpen && (
        <Modal
          title="保存逻辑数据集"
          onClose={() => {
            if (!createDataset.isPending) setCreateOpen(false)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={createDataset.isPending}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button
                disabled={!datasetName.trim() || selectedCount === 0 || isSyncing || createDataset.isPending}
                title={
                  isSyncing
                    ? "目录正在更新，请等待完成后再保存"
                    : !datasetName.trim()
                      ? "请填写逻辑数据集名称"
                      : undefined
                }
                onClick={() => createDataset.mutate()}
              >
                {createDataset.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                保存到数据库
              </Button>
            </div>
          }
        >
          <ErrorNotice error={createDataset.error} />
          <p className="text-sm text-muted-foreground">
            保存 {selectedCount.toLocaleString()} 个电池成员；不会复制或移动原始文件。
          </p>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="logical-dataset-name" className="text-sm font-medium">
              逻辑数据集名称
            </label>
            <Input
              id="logical-dataset-name"
              autoFocus
              required
              maxLength={200}
              placeholder="例如：NASA 与 CALCE 混合子集"
              value={datasetName}
              onChange={(event) => setDatasetName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="logical-dataset-description" className="text-sm font-medium">
              备注
            </label>
            <Textarea
              id="logical-dataset-description"
              rows={3}
              maxLength={2000}
              placeholder="可选"
              value={datasetDescription}
              onChange={(event) => setDatasetDescription(event.target.value)}
            />
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <div className="border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground">
              将保存的成员
            </div>
            <div className="divide-y divide-border">
              {selectionRows.map((item) => {
                const source = sources.find((candidate) => candidate.id === item.source_id)
                const count = item.include_all
                  ? Math.max(
                      0,
                      (source?.available_battery_count ?? 0) - (item.excluded_battery_ids?.length ?? 0),
                    )
                  : (item.battery_ids?.length ?? 0)
                return (
                  <div
                    className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                    key={item.source_id}
                  >
                    <span className="truncate">{source?.name ?? "已移除的数据集"}</span>
                    <span className="font-mono text-xs tabular-nums">{count.toLocaleString()}</span>
                  </div>
                )
              })}
            </div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="删除逻辑数据集"
          onClose={() => {
            if (!deleteDataset.isPending) setDeleteTarget(null)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={deleteDataset.isPending}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={deleteDataset.isPending}
                onClick={() => deleteDataset.mutate(deleteTarget.id)}
              >
                {deleteDataset.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                删除数据集
              </Button>
            </div>
          }
        >
          <p>
            确定删除逻辑数据集“{deleteTarget.name}”吗？成员清单会移除，原始电池文件不受影响。此操作无法撤销。
          </p>
          <ErrorNotice error={deleteDataset.error} />
        </Modal>
      )}

      {detail && <BatteryDetails id={detail} sources={sources} onClose={() => setDetail(null)} />}
      {datasetDetail && (
        <LogicalDatasetDetails
          id={datasetDetail}
          onClose={() => setDatasetDetail(null)}
          onCreateSplit={(id) => navigate(`/splits?create=1&logical_dataset_id=${encodeURIComponent(id)}`)}
        />
      )}
    </div>
  )
}

function SelectionCartBar({
  count,
  sourceCount,
  onOpen,
  onClear,
  onCreateDataset,
  onCreateSplit,
  onContinue,
}: {
  count: number
  sourceCount: number
  onOpen: () => void
  onClear: () => void
  onCreateDataset?: () => void
  onCreateSplit?: () => void
  onContinue?: () => void
}) {
  return (
    <section
      className="sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-popover px-3 py-2.5 shadow-md"
      aria-label="已选电池"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium">选择篮</p>
        <p className="text-xs text-muted-foreground">
          {count.toLocaleString()} 个电池 · {sourceCount} 个物理数据集
        </p>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onOpen}>
          查看成员
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear}>
          清空
        </Button>
        {onCreateDataset && (
          <Button size="sm" variant="outline" onClick={onCreateDataset}>
            <Plus aria-hidden="true" />
            保存为逻辑数据集
          </Button>
        )}
        {onCreateSplit && (
          <Button size="sm" onClick={onCreateSplit}>
            创建数据集
          </Button>
        )}
        {onContinue && (
          <Button size="sm" onClick={onContinue}>
            设置分组
          </Button>
        )}
      </div>
    </section>
  )
}

function LogicalDatasetList({
  query,
  onOpen,
  onDelete,
  onCreateSplit,
}: {
  query: ReturnType<typeof useQuery<Schema["Page_LogicalDataset_"]>>
  onOpen: (id: string) => void
  onDelete: (dataset: Schema["LogicalDataset"]) => void
  onCreateSplit: (dataset: Schema["LogicalDataset"]) => void
}) {
  return (
    <section className="flex flex-col gap-3" aria-label="逻辑数据集">
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : !query.data?.items.length ? (
        <Empty title="还没有逻辑数据集">
          <p className="text-sm text-muted-foreground">
            从物理数据集打开文件夹，选择电池后保存为逻辑数据集。
          </p>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">数据集</TableHead>
                <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">成员</TableHead>
                <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">来源</TableHead>
                <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">状态</TableHead>
                <TableHead className="h-9 w-10 bg-muted/40 px-2">
                  <span className="sr-only">操作</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.items.map((dataset) => (
                <TableRow key={dataset.id}>
                  <TableCell className="px-4 py-3">
                    <button
                      type="button"
                      className="flex flex-col items-start gap-0.5 text-left"
                      onClick={() => onOpen(dataset.id)}
                    >
                      <span className="text-sm font-medium text-foreground hover:text-primary">
                        {dataset.name}
                      </span>
                      {dataset.description && (
                        <span className="line-clamp-1 text-xs text-muted-foreground">
                          {dataset.description}
                        </span>
                      )}
                    </button>
                  </TableCell>
                  <TableCell className="px-4 py-3 tabular-nums">
                    {dataset.member_count.toLocaleString()}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {dataset.source_snapshot.length} 个来源
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge
                      variant="outline"
                      className={cn(
                        "h-5 rounded-full px-2 text-[11px] font-medium",
                        dataset.stale
                          ? "border-warning/30 bg-warning/10 text-warning"
                          : "border-success/30 bg-success/10 text-success",
                      )}
                    >
                      {dataset.stale ? "来源已更新" : "当前"}
                    </Badge>
                  </TableCell>
                  <TableCell className="px-2 py-3 text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`数据集操作：${dataset.name}`}>
                          <MoreHorizontal aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem onSelect={() => onOpen(dataset.id)}>查看详情</DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={dataset.stale}
                          title={dataset.stale ? "来源已更新，请重新保存逻辑数据集" : undefined}
                          onSelect={() => onCreateSplit(dataset)}
                        >
                          创建数据集
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(dataset)}>
                          <Trash2 aria-hidden="true" />
                          删除数据集
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}

function LogicalDatasetDetails({
  id,
  onClose,
  onCreateSplit,
}: {
  id: string
  onClose: () => void
  onCreateSplit: (id: string) => void
}) {
  const [page, setPage] = useState(1)
  const dataset = useQuery({
    queryKey: ["logical-dataset", id],
    queryFn: ({ signal }) => api.logicalDataset(id, signal),
  })
  const members = useQuery({
    queryKey: ["logical-dataset-members", id, page],
    queryFn: ({ signal }) => api.logicalDatasetMembers(id, page, signal),
    placeholderData: keepPreviousData,
  })
  return (
    <Modal
      title={dataset.data?.name ?? "逻辑数据集"}
      onClose={onClose}
      wide
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
          <Button
            disabled={dataset.data?.stale}
            title={dataset.data?.stale ? "来源已更新，请重新保存逻辑数据集" : undefined}
            onClick={() => onCreateSplit(id)}
          >
            创建数据集
          </Button>
        </div>
      }
    >
      <ErrorNotice error={dataset.error ?? members.error} />
      {dataset.isPending ? (
        <Loading />
      ) : dataset.data ? (
        <>
          <Details
            values={{
              成员: dataset.data.member_count.toLocaleString(),
              来源: dataset.data.source_snapshot
                .map((item) => String(item.source_name ?? "数据集"))
                .join("、"),
              状态: dataset.data.stale ? "物理数据发生变化，请重新选择保存" : "当前",
              创建时间: date(dataset.data.created_at),
              备注: dataset.data.description || "—",
            }}
          />
          <div className="overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    电池文件
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    化学体系
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">容量</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">温度</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    文件状态
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.data?.items.map((battery) => (
                  <TableRow key={battery.id}>
                    <TableCell className="px-3 py-2 font-mono text-xs">{battery.file_name}</TableCell>
                    <TableCell className="px-3 py-2">{display(battery.metadata.chemistry)}</TableCell>
                    <TableCell className="px-3 py-2 tabular-nums">
                      {metadataValue(battery.metadata.nominal_capacity_ah, "Ah")}
                    </TableCell>
                    <TableCell className="px-3 py-2 tabular-nums">
                      {metadataValue(battery.metadata.temperature_c, "°C")}
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 rounded-full px-2 text-[11px] font-medium",
                          battery.availability === "available"
                            ? "border-success/30 bg-success/10 text-success"
                            : "border-border bg-muted text-muted-foreground",
                        )}
                      >
                        {battery.availability === "available" ? "可用" : "已移除"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {(members.data?.total ?? 0) > 50 && (
            <Pager page={page} size={50} total={members.data?.total ?? 0} onChange={setPage} />
          )}
        </>
      ) : null}
    </Modal>
  )
}

function BatteryDetails({
  id,
  sources,
  onClose,
}: {
  id: string
  sources: DataSource[]
  onClose: () => void
}) {
  const query = useQuery({ queryKey: ["battery", id], queryFn: ({ signal }) => api.battery(id, signal) })
  const battery = query.data
  const numbers = Object.entries(battery?.metadata ?? {}).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number",
  )
  const sequences = Object.entries(battery?.metadata ?? {}).filter(
    (entry): entry is [string, number[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((value) => typeof value === "number"),
  )
  return (
    <Modal title={battery?.file_name ?? "电池详情"} onClose={onClose} wide>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : (
        battery && (
          <>
            <Details
              values={{
                来源: sources.find((item) => item.id === battery.source_id)?.name,
                路径: battery.relative_key,
                状态: battery.availability === "available" ? "可用" : battery.availability,
                文件大小: battery.file_size_bytes
                  ? `${(battery.file_size_bytes / 1024 / 1024).toFixed(2)} MB`
                  : "—",
                最近修改: battery.modified_at_ns
                  ? date(new Date(battery.modified_at_ns / 1_000_000).toISOString())
                  : "—",
                登记时间: date(battery.created_at),
              }}
            />
            <h3 className="text-sm font-semibold">统计特征</h3>
            {numbers.length ? (
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {numbers.map(([key, value]) => (
                  <div key={key} className="rounded-lg border border-border px-3 py-2.5">
                    <dt className="text-xs text-muted-foreground">{metadataNames[key] ?? key}</dt>
                    <dd className="mt-0.5 text-lg font-semibold tabular-nums">{number(value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">此文件尚无登记的数值统计特征。</p>
            )}
            {sequences.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        统计序列
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        样本数
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        最小值
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        最大值
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        均值
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sequences.map(([key, values]) => (
                      <TableRow key={key}>
                        <TableCell className="px-3 py-2">{metadataNames[key] ?? key}</TableCell>
                        <TableCell className="px-3 py-2 tabular-nums">{values.length}</TableCell>
                        <TableCell className="px-3 py-2 tabular-nums">
                          {number(Math.min(...values))}
                        </TableCell>
                        <TableCell className="px-3 py-2 tabular-nums">
                          {number(Math.max(...values))}
                        </TableCell>
                        <TableCell className="px-3 py-2 tabular-nums">
                          {number(values.reduce((sum, value) => sum + value / values.length, 0))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )
      )}
    </Modal>
  )
}
