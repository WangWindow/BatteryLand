import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  CircleAlert,
  CircleCheck,
  Download,
  Loader2,
  Plus,
  Search,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { api, download } from "../api/client"
import type { Battery, Schema, Split, SplitWrite } from "../api/types"
import { useSelection } from "../app/context"
import { AvailabilityTag, BatteryExplorer, IndeterminateCheckbox } from "../components/battery-explorer"
import { Details, Empty, ErrorNotice, Loading, Modal, PageHeader, Pager } from "../components/common"
import { type DatasetDescriptionIndex, findDatasetDescription } from "../lib/dataset-roots"
import { date, partitions, partLabel } from "../lib/format"
import { countSelection, type Selection } from "../lib/selection"

async function collectRows(selection: Selection): Promise<Battery[]> {
  const sourceSelections = Object.values(selection)
  const rows: Battery[] = []
  let page = 1
  while (true) {
    const result = await api.selectionPreview({ source_selections: sourceSelections }, page)
    rows.push(...result.items)
    if (rows.length >= result.total) return rows
    if (!result.items.length) throw new Error("目录已变化，请重新选择电池")
    page += 1
  }
}

async function collectLogicalRows(id: string): Promise<Battery[]> {
  const rows: Battery[] = []
  let page = 1
  while (true) {
    const result = await api.logicalDatasetMembers(id, page)
    rows.push(...result.items)
    if (rows.length >= result.total) return rows
    if (!result.items.length) throw new Error("逻辑数据集成员已变化，请重新打开")
    page += 1
  }
}

async function collectSplitRows(id: string) {
  const rows: Battery[] = [],
    assigned: Record<string, "train" | "val" | "test"> = {}
  for (const partition of partitions) {
    let page = 1
    while (true) {
      const result = await api.splitMembers(id, partition, page)
      rows.push(...result.items)
      for (const item of result.items) assigned[item.id] = partition
      if (!result.items.length || page * 100 >= result.total) break
      page += 1
    }
  }
  return { rows, assigned }
}

const partitionColor: Record<(typeof partitions)[number], string> = {
  train: "bg-chart-1",
  val: "bg-chart-2",
  test: "bg-chart-3",
}

function splitRootAliases(split: Split): string[] {
  return split.sources.flatMap((source) => (typeof source.root_alias === "string" ? [source.root_alias] : []))
}

function RatioBar({ values }: { values: Record<(typeof partitions)[number], number> }) {
  const total = values.train + values.val + values.test
  return (
    <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      {total > 0 &&
        partitions.map((part) =>
          values[part] > 0 ? (
            <div
              key={part}
              className={cn("h-full first:rounded-l-full last:rounded-r-full", partitionColor[part])}
              style={{ width: `${(values[part] / total) * 100}%` }}
            />
          ) : null,
        )}
    </div>
  )
}

function RatioSlider({
  id,
  label,
  value,
  max,
  onChange,
}: {
  id: string
  label: string
  value: number
  max: number
  onChange: (value: number) => void
}) {
  const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex items-center justify-between text-sm">
        <span>{label}</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">{value}%</span>
      </label>
      <input
        id={id}
        type="range"
        min="0"
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{
          background: `linear-gradient(to right, var(--primary) ${percent}%, var(--muted) ${percent}%)`,
        }}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-background [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-sm"
      />
    </div>
  )
}

export function SplitWorkspace({ datasetDescriptions }: { datasetDescriptions?: DatasetDescriptionIndex }) {
  const [params, setParams] = useSearchParams()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [importOpen, setImportOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Split | null>(null)
  const query = useQuery({
    queryKey: ["splits", page, search],
    queryFn: ({ signal }) => api.splits({ page, page_size: 30, q: search }, signal),
    placeholderData: keepPreviousData,
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteSplit(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["splits"] })
      void client.invalidateQueries({ queryKey: ["sources"] })
      if (query.data?.items.length === 1 && page > 1) setPage((current) => current - 1)
      setDeleteTarget(null)
    },
  })
  const hasCustomDatasets = query.data?.items.some((item) => item.origin !== "builtin") ?? false
  if (params.has("create"))
    return (
      <SplitWizard
        close={() => setParams({ view: "datasets" })}
        logicalDatasetId={params.get("logical_dataset_id") ?? undefined}
        fromSelection={params.get("from_selection") === "1"}
        datasetDescriptions={datasetDescriptions}
      />
    )
  if (params.get("edit"))
    return (
      <SplitWizard
        close={() => setParams({ view: "datasets" })}
        editSplitId={params.get("edit") ?? undefined}
        datasetDescriptions={datasetDescriptions}
      />
    )
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索数据集"
            placeholder="搜索数据集名称…"
            className="pl-8"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
          />
        </div>
        <div className="split-actions ml-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            导入 JSON
          </Button>
          <Button onClick={() => setParams({ view: "datasets", create: "1" })}>
            <Plus aria-hidden="true" />
            新建数据集
          </Button>
        </div>
      </div>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : !query.data?.items.length ? (
        <Empty title={search ? "没有匹配的数据集" : "还没有可用的数据集"}>
          {search ? (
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
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                直接选择电池并分配训练、验证和测试数据，或导入已有划分 JSON。
              </p>
              <Button onClick={() => setParams({ view: "datasets", create: "1" })}>新建数据集</Button>
            </>
          )}
        </Empty>
      ) : (
        <>
          <div className="mt-3 overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">数据集</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">版本</TableHead>
                  <TableHead
                    className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground"
                    title="训练 / 验证 / 测试"
                  >
                    训练 / 验证 / 测试
                  </TableHead>
                  {hasCustomDatasets && (
                    <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">类型</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((split) => {
                  const description = findDatasetDescription(
                    datasetDescriptions,
                    splitRootAliases(split),
                    split.name,
                  )
                  return (
                    <TableRow key={split.id}>
                      <TableCell className="px-4 py-3">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              className="text-sm font-medium text-foreground hover:text-primary"
                              onClick={() => setParams({ view: "datasets", open: split.id })}
                            >
                              {split.name}
                            </button>
                            {!split.execution_ready && (
                              <Badge
                                variant="outline"
                                className="h-5 rounded-full border-warning/30 bg-warning/10 px-2 text-[11px] font-medium text-warning"
                              >
                                未就绪
                              </Badge>
                            )}
                          </div>
                          {description && (
                            <span className="line-clamp-1 text-xs text-muted-foreground" title={description}>
                              {description}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 font-mono text-xs">v{split.version}</TableCell>
                      <TableCell className="px-4 py-3 tabular-nums">
                        {split.counts.train} / {split.counts.val} / {split.counts.test}
                      </TableCell>
                      {hasCustomDatasets && (
                        <TableCell className="px-4 py-3 text-muted-foreground">
                          {split.origin === "builtin" ? "内置" : "自建"}
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          {(query.data.total ?? 0) > 30 && (
            <Pager page={page} size={30} total={query.data.total} onChange={setPage} />
          )}
        </>
      )}
      {params.get("open") && (
        <SplitDetails
          id={params.get("open") ?? ""}
          close={() => setParams({ view: "datasets" })}
          onDelete={(split) => {
            setDeleteTarget(split)
            setParams({ view: "datasets" })
          }}
        />
      )}
      {importOpen && <SplitImport onClose={() => setImportOpen(false)} />}
      {deleteTarget && (
        <Modal
          title="删除数据集"
          onClose={() => {
            if (!remove.isPending) setDeleteTarget(null)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={remove.isPending} onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget.id)}
              >
                {remove.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                删除数据集
              </Button>
            </div>
          }
        >
          <p>
            确定删除“{deleteTarget.name}”吗？已被实验引用的版本会由后端保护，其余版本将删除。此操作无法撤销。
          </p>
          <ErrorNotice error={remove.error} />
        </Modal>
      )}
    </>
  )
}

function SplitDetails({
  id,
  close,
  onDelete,
}: {
  id: string
  close: () => void
  onDelete: (split: Split) => void
}) {
  const navigate = useNavigate()
  const split = useQuery({ queryKey: ["split", id], queryFn: ({ signal }) => api.split(id, signal) })
  const sources = useQuery({ queryKey: ["sources"], queryFn: ({ signal }) => api.sources(signal) })
  const [partition, setPartition] = useState("train"),
    [page, setPage] = useState(1),
    [showMembers, setShowMembers] = useState(false),
    [memberSearch, setMemberSearch] = useState("")
  const members = useQuery({
    queryKey: ["split-members", id, partition, page, memberSearch],
    enabled: showMembers,
    queryFn: ({ signal }) => api.splitMembers(id, partition, page, memberSearch, signal),
  })
  const manifestMemberNames = providerPartitionMembers(split.data?.payload, partition)
  const partitionIssues = (split.data?.resolution.issues ?? []).filter(
    (issue) => issue.status !== "empty_partition" && manifestMemberNames.includes(issue.file_name),
  )
  const visiblePartitionIssues = partitionIssues.filter((issue) =>
    issue.file_name.toLocaleLowerCase().includes(memberSearch.trim().toLocaleLowerCase()),
  )
  const unavailableOnPage =
    members.data?.items.filter((item) => item.availability !== "available").length ?? 0
  const visibleProblemCount = unavailableOnPage + visiblePartitionIssues.length
  const exportFile = useMutation({
    mutationFn: () =>
      download(`/splits/${encodeURIComponent(id)}/export`, `${split.data?.name ?? "split"}.json`),
  })
  return (
    <Modal
      title={split.data?.name ?? "划分详情"}
      onClose={close}
      wide
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button variant="outline" onClick={close}>
            关闭
          </Button>
          <Button
            variant="destructive"
            disabled={split.data?.read_only}
            title={split.data?.read_only ? "内置数据集为只读，不能删除" : undefined}
            onClick={() => split.data && onDelete(split.data)}
          >
            <Trash2 aria-hidden="true" />
            删除数据集
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={exportFile.isPending} onClick={() => exportFile.mutate()}>
              {exportFile.isPending ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              导出 JSON
            </Button>
            <Button
              variant="outline"
              disabled={split.data?.read_only}
              title={split.data?.read_only ? "内置数据集为只读，不能编辑" : undefined}
              onClick={() => navigate(`/data?view=datasets&edit=${encodeURIComponent(id)}`)}
            >
              编辑数据集
            </Button>
            <Button
              disabled={!split.data?.execution_ready}
              title={split.data?.execution_ready ? undefined : "数据集未就绪，不能用于训练"}
              onClick={() => navigate(`/experiments/new?split=${encodeURIComponent(id)}`)}
            >
              用于新实验
            </Button>
          </div>
        </div>
      }
    >
      <ErrorNotice error={split.error ?? exportFile.error} />
      {split.isPending ? (
        <Loading />
      ) : (
        split.data && (
          <>
            <Details
              values={{
                版本: `v${split.data.version}`,
                类型:
                  split.data.origin === "builtin"
                    ? "内置数据集"
                    : split.data.origin === "imported"
                      ? "导入的数据集"
                      : "自建数据集",
                来源: split.data.sources
                  .map((source) => {
                    if (typeof source.name === "string") return source.name
                    const sourceId = source.id ?? source.source_id
                    return sources.data?.items.find((item) => item.id === sourceId)?.name ?? "—"
                  })
                  .join(" + "),
                创建时间: date(split.data.created_at),
                训练集: split.data.counts.train,
                验证集: split.data.counts.val,
                测试集: split.data.counts.test,
              }}
            />
            {!split.data.execution_ready && (
              <Alert className="border-warning/30 bg-warning/10 [&>svg]:text-warning">
                <TriangleAlert aria-hidden="true" />
                <AlertTitle className="text-warning">当前无法用于训练</AlertTitle>
                <AlertDescription className="text-warning/90">
                  {split.data.resolution.missing > 0 && `缺少 ${split.data.resolution.missing} 个文件。`}
                  {split.data.resolution.ambiguous > 0 &&
                    `有 ${split.data.resolution.ambiguous} 个文件名对应多个电池。`}
                  {split.data.resolution.duplicates > 0 &&
                    `有 ${split.data.resolution.duplicates} 个重复成员。`}
                  {split.data.resolution.manifest_missing && "内置划分清单已不存在。"}
                  {(split.data.resolution.issues ?? []).some((issue) => issue.status === "empty_partition") &&
                    "存在空分组。"}{" "}
                  展开电池成员，可按训练、验证和测试分组定位问题文件。
                </AlertDescription>
              </Alert>
            )}
            <Statistics statistics={split.data.statistics} />
            <div>
              <Button variant="outline" onClick={() => setShowMembers(!showMembers)}>
                {showMembers ? "隐藏成员" : "查看电池成员"}
              </Button>
            </div>
            {showMembers && (
              <section className="flex flex-col gap-3" aria-label="电池成员">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold">电池成员</h3>
                    <p className="text-xs text-muted-foreground">
                      按分组浏览文件；异常成员会标出原因和来源位置。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {members.data?.total.toLocaleString() ?? "—"} 个已登记成员
                    </span>
                    {members.data && (
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 rounded-full px-2 text-[11px] font-medium",
                          visibleProblemCount > 0
                            ? "border-warning/30 bg-warning/10 text-warning"
                            : members.data.total > 0
                              ? "border-success/30 bg-success/10 text-success"
                              : "border-border bg-muted text-muted-foreground",
                        )}
                      >
                        {visibleProblemCount > 0
                          ? `${visibleProblemCount} 个问题文件`
                          : members.data.total > 0
                            ? "未发现异常"
                            : "没有已登记成员"}
                      </Badge>
                    )}
                  </div>
                </div>
                <fieldset className="m-0 inline-flex w-fit min-w-0 rounded-lg bg-muted p-[3px]">
                  <legend className="sr-only">选择数据分组</legend>
                  {partitions.map((item) => {
                    const active = partition === item
                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                          active
                            ? "bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        key={item}
                        onClick={() => {
                          setPartition(item)
                          setPage(1)
                        }}
                        type="button"
                      >
                        {partLabel[item]}
                        <span className="font-mono text-[11px] tabular-nums">
                          {(split.data?.counts[item] ?? 0).toLocaleString()}
                        </span>
                      </button>
                    )
                  })}
                </fieldset>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative w-full sm:max-w-xs">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label="搜索电池成员"
                      placeholder="按文件名或路径搜索…"
                      className="pl-8"
                      value={memberSearch}
                      onChange={(event) => {
                        setMemberSearch(event.target.value)
                        setPage(1)
                      }}
                    />
                  </div>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {members.data?.total.toLocaleString() ?? "—"} 项匹配
                  </span>
                </div>
                <ErrorNotice error={members.error} />
                {members.isPending ? (
                  <Loading />
                ) : (
                  <>
                    {visiblePartitionIssues.length > 0 && (
                      <div
                        className="overflow-hidden rounded-lg border border-warning/30 bg-warning/5"
                        role="alert"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/20 px-3 py-2">
                          <strong className="text-xs font-medium">未匹配的清单文件</strong>
                          <span className="text-xs text-muted-foreground">
                            {visiblePartitionIssues.length} 项需要处理
                          </span>
                        </div>
                        <div className="divide-y divide-warning/20">
                          {visiblePartitionIssues.map((issue) => (
                            <div
                              className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs"
                              key={`${issue.file_name}-${issue.status}`}
                            >
                              <code className="font-mono break-all" title={issue.file_name}>
                                {issue.file_name}
                              </code>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "h-5 rounded-full px-2 text-[11px] font-medium",
                                  issue.status === "ambiguous"
                                    ? "border-warning/30 bg-warning/10 text-warning"
                                    : "border-destructive/30 bg-destructive/10 text-destructive",
                                )}
                              >
                                {resolutionLabel(issue.status)}
                              </Badge>
                              {issue.candidates && issue.candidates.length > 0 && (
                                <span className="w-full text-muted-foreground">
                                  候选来源：
                                  {issue.candidates
                                    .map(
                                      (candidate) => `${candidate.source_name} · ${candidate.relative_key}`,
                                    )
                                    .join(" / ")}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {members.data?.items.length ? (
                      <div className="overflow-hidden rounded-lg border border-border">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead className="h-9 w-14 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                                #
                              </TableHead>
                              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                                电池文件
                              </TableHead>
                              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                                数据来源
                              </TableHead>
                              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                                状态
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {members.data.items.map((item, index) => (
                              <TableRow
                                className={
                                  item.availability === "available"
                                    ? undefined
                                    : item.availability === "missing"
                                      ? "is-missing"
                                      : "is-warning"
                                }
                                key={item.id}
                              >
                                <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums text-muted-foreground">
                                  {((page - 1) * 100 + index + 1).toLocaleString()}
                                </TableCell>
                                <TableCell className="px-3 py-2 whitespace-normal">
                                  <code className="font-mono text-xs break-all" title={item.file_name}>
                                    {item.file_name}
                                  </code>
                                  <span
                                    className="mt-0.5 block text-[11px] break-all text-muted-foreground"
                                    title={item.relative_key}
                                  >
                                    {item.relative_key}
                                  </span>
                                </TableCell>
                                <TableCell className="px-3 py-2 text-muted-foreground">
                                  {sources.data?.items.find((source) => source.id === item.source_id)?.name ??
                                    "未知来源"}
                                </TableCell>
                                <TableCell className="px-3 py-2">
                                  <AvailabilityTag availability={item.availability} />
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : visiblePartitionIssues.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
                        {memberSearch ? "没有匹配的电池文件。" : "此分组没有已登记的电池文件。"}
                      </div>
                    ) : null}
                    {(members.data?.total ?? 0) > 100 && (
                      <Pager page={page} size={100} total={members.data?.total ?? 0} onChange={setPage} />
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )
      )}
    </Modal>
  )
}

function resolutionLabel(status: string): string {
  return (
    {
      missing: "未找到文件",
      ambiguous: "文件名对应多个电池",
      duplicate_member: "文件重复出现在多个分组",
      empty_partition: "分组为空",
    }[status] ?? status
  )
}

function providerPartitionMembers(payload: Split["payload"], partition: string): string[] {
  const providerSplit = payload?.provider_split
  if (!providerSplit || typeof providerSplit !== "object" || Array.isArray(providerSplit)) return []
  const members = (providerSplit as Record<string, unknown>)[partition]
  return Array.isArray(members) ? members.filter((name): name is string => typeof name === "string") : []
}

function uniqueIssues(issues: Schema["ImportIssue"][]): Schema["ImportIssue"][] {
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = [
      issue.file_name,
      issue.status,
      issue.partition ?? "",
      (issue.candidates ?? []).map((candidate) => candidate.battery_id).join(","),
    ].join(":")
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function FileField({
  id,
  label,
  accept,
  file,
  onChange,
}: {
  id: string
  label: string
  accept: string
  file: File | null
  onChange: (file: File | null) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()}>
          选择文件
        </Button>
        <span className={cn("text-sm", file ? "text-foreground" : "text-muted-foreground")}>
          {file?.name ?? "未选择文件"}
        </span>
        <input
          ref={ref}
          id={id}
          type="file"
          accept={accept}
          aria-label={label}
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            onChange(event.target.files?.[0] ?? null)
            event.target.value = ""
          }}
        />
      </div>
    </div>
  )
}

function SplitImport({ onClose }: { onClose: () => void }) {
  const client = useQueryClient(),
    navigate = useNavigate()
  const [file, setFile] = useState<File | null>(null)
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const preview = useMutation({
    mutationFn: (data: { file: File; bindings: Record<string, string> }) =>
      api.previewSplitImport(data.file, data.bindings),
  })
  const save = useMutation({
    mutationFn: () => {
      if (!file) throw new Error("请选择划分 JSON 文件")
      return api.importSplit(file, bindings)
    },
    onSuccess: (split) => {
      client.invalidateQueries({ queryKey: ["splits"] })
      onClose()
      navigate(`/data?view=datasets&open=${encodeURIComponent(split.id)}`)
    },
  })
  const issues = preview.data?.resolution.issues ?? []
  const ambiguous = issues.filter((issue) => issue.status === "ambiguous")
  const bindingComplete = ambiguous.every((issue) => Boolean(bindings[issue.file_name]))
  const canSave = Boolean(preview.data?.execution_ready && bindingComplete && !preview.isPending)
  return (
    <Modal
      title="导入训练数据集"
      onClose={onClose}
      wide
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={!canSave || save.isPending}
            title={canSave ? undefined : "先完成预览并处理所有重名文件"}
            onClick={() => save.mutate()}
          >
            {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            导入数据集
          </Button>
        </div>
      }
    >
      <p className="text-sm text-muted-foreground">
        上传包含 dataset、train、val、test 的 JSON。系统会在所有已索引来源中匹配文件名。
      </p>
      <FileField
        id="split-import-file"
        label="划分 JSON"
        accept=".json,application/json"
        file={file}
        onChange={(next) => {
          setFile(next)
          setBindings({})
          preview.reset()
          if (next) preview.mutate({ file: next, bindings: {} })
        }}
      />
      <ErrorNotice error={preview.error ?? save.error} />
      {preview.data && (
        <>
          <Details
            values={{
              数据集: preview.data.name,
              电池数量: Object.values(preview.data.counts).reduce((sum, count) => sum + count, 0),
              匹配: preview.data.resolution.matched,
              重名待确认: preview.data.resolution.ambiguous,
              未找到: preview.data.resolution.missing,
            }}
          />
          {ambiguous.length > 0 && (
            <section className="flex flex-col gap-3" aria-label="确认同名文件来源">
              <div>
                <h3 className="text-sm font-semibold">确认重名文件</h3>
                <p className="text-xs text-muted-foreground">
                  每个文件名对应多个来源，请选择划分 JSON 实际指向的电池。
                </p>
              </div>
              {ambiguous.map((issue, index) => (
                <Field key={issue.file_name}>
                  <FieldLabel htmlFor={`split-binding-${index}`}>{issue.file_name}</FieldLabel>
                  <NativeSelect
                    id={`split-binding-${index}`}
                    aria-label={`选择 ${issue.file_name} 的匹配电池`}
                    disabled={preview.isPending}
                    value={bindings[issue.file_name] ?? ""}
                    onChange={(event) => {
                      const next = { ...bindings, [issue.file_name]: event.target.value }
                      setBindings(next)
                      if (file) preview.mutate({ file, bindings: next })
                    }}
                  >
                    <NativeSelectOption value="">选择来源…</NativeSelectOption>
                    {issue.candidates?.map((candidate) => (
                      <NativeSelectOption key={candidate.battery_id} value={candidate.battery_id}>
                        {candidate.source_name} · {candidate.relative_key}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ))}
            </section>
          )}
          {issues.some((issue) => issue.status !== "ambiguous") && (
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">需要修正的内容</h3>
              <ul className="list-disc pl-5 text-sm text-muted-foreground">
                {uniqueIssues(issues.filter((issue) => issue.status !== "ambiguous")).map((issue) => (
                  <li key={`${issue.file_name}-${issue.status}-${issue.partition ?? ""}`}>
                    {issue.file_name || issue.partition || "数据文件"} · {resolutionLabel(issue.status)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {preview.data.execution_ready ? (
            <Alert className="border-success/30 bg-success/10 py-2 [&>svg]:text-success">
              <CircleCheck aria-hidden="true" />
              <AlertDescription className="text-success">所有成员已唯一匹配，可以导入。</AlertDescription>
            </Alert>
          ) : (
            <Alert className="border-destructive/30 bg-destructive/10 py-2 [&>svg]:text-destructive">
              <CircleAlert aria-hidden="true" />
              <AlertDescription className="text-destructive">
                先处理重名、缺失文件或空分组后才能导入训练数据集。
              </AlertDescription>
            </Alert>
          )}
        </>
      )}
    </Modal>
  )
}

function Statistics({ statistics }: { statistics: Schema["DatasetStatistics"] | null | undefined }) {
  const [scope, setScope] = useState<"all" | "train" | "val" | "test">("all")
  if (!statistics) return <p className="text-sm text-muted-foreground">尚无预计算统计特征。</p>
  const scopes = ["all", ...partitions] as const
  const values = statistics.scopes[scope]
  return (
    <section aria-label="数据统计" className="flex flex-col gap-3">
      <Tabs value={scope} onValueChange={(value) => setScope(value as typeof scope)}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList variant="line" aria-label="统计范围">
            {scopes.map((key) => (
              <TabsTrigger key={key} value={key} className="px-2.5">
                {key === "all" ? "全部" : partLabel[key]}
              </TabsTrigger>
            ))}
          </TabsList>
          <span className="text-xs text-muted-foreground">{values.sample_count.toLocaleString()} 个样本</span>
        </div>
        {scopes.map((key) => (
          <TabsContent key={key} value={key} className="mt-2">
            <ScopeStatistics values={statistics.scopes[key]} />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

function ScopeStatistics({ values }: { values: Schema["StatisticsScope"] }) {
  if (!Object.keys(values.attributes).length)
    return <p className="text-sm text-muted-foreground">没有已登记的属性。</p>
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">属性</TableHead>
            <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">分布或范围</TableHead>
            <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
              有效
            </TableHead>
            <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
              缺失
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(values.attributes).map(([name, value]) => (
            <TableRow key={name}>
              <TableCell className="px-3 py-2">{name}</TableCell>
              <TableCell className="px-3 py-2 text-muted-foreground">
                {value.kind === "numeric"
                  ? `均值 ${value.mean ?? "—"} · ${value.min ?? "—"} – ${value.max ?? "—"}`
                  : (value.categories?.map((item) => `${String(item.value)} (${item.count})`).join(" · ") ??
                    "—")}
              </TableCell>
              <TableCell className="px-3 py-2 text-right tabular-nums">{value.valid_count}</TableCell>
              <TableCell className="px-3 py-2 text-right tabular-nums">{value.missing_count}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function SplitWizard({
  close,
  logicalDatasetId,
  editSplitId,
  fromSelection = false,
  datasetDescriptions,
}: {
  close: () => void
  logicalDatasetId?: string
  editSplitId?: string
  fromSelection?: boolean
  datasetDescriptions?: DatasetDescriptionIndex
}) {
  const navigate = useNavigate(),
    client = useQueryClient()
  const { value: selection, setValue: setSelection } = useSelection()
  const sourcesQuery = useQuery({ queryKey: ["sources"], queryFn: ({ signal }) => api.sources(signal) })
  const logicalDataset = useQuery({
    queryKey: ["logical-dataset", logicalDatasetId],
    queryFn: ({ signal }) => api.logicalDataset(logicalDatasetId ?? "", signal),
    enabled: Boolean(logicalDatasetId),
  })
  const editSplit = useQuery({
    queryKey: ["split", editSplitId],
    queryFn: ({ signal }) => api.split(editSplitId ?? "", signal),
    enabled: Boolean(editSplitId),
  })
  const editInitialized = useRef(false)
  const sources = sourcesQuery.data?.items ?? []
  const [step, setStep] = useState(editSplitId || logicalDatasetId ? 1 : 0),
    [name, setName] = useState(""),
    [manual, setManual] = useState(Boolean(editSplitId)),
    [fillRest, setFillRest] = useState(!editSplitId)
  const [train, setTrain] = useState(70),
    [val, setVal] = useState(15),
    [seed, setSeed] = useState(42)
  const [rows, setRows] = useState<Battery[]>([]),
    [assigned, setAssigned] = useState<Record<string, "train" | "val" | "test">>({})
  const total = editSplitId
    ? rows.length
    : logicalDatasetId
      ? (logicalDataset.data?.member_count ?? 0)
      : countSelection(selection, sources)
  const selectionInitialized = useRef(false)
  useEffect(() => {
    if (!fromSelection || selectionInitialized.current || !total) return
    selectionInitialized.current = true
    setStep(1)
  }, [fromSelection, total])
  const [marked, setMarked] = useState<string[]>([]),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1)
  const [preview, setPreview] = useState<{
    body: SplitWrite
    counts: Schema["SplitPreviewCounts"]
    execution_ready: boolean
    resolution: Schema["ImportResolution"]
  } | null>(null)
  const expand = useMutation({
    mutationFn: async () => {
      if (editSplitId) return collectSplitRows(editSplitId)
      const items = logicalDatasetId
        ? await collectLogicalRows(logicalDatasetId)
        : await collectRows(selection)
      return { rows: items, assigned: {} as Record<string, "train" | "val" | "test"> }
    },
    onSuccess: ({ rows: items, assigned: initialAssignments }) => {
      setRows(items)
      setManual(true)
      setAssigned(initialAssignments)
      setMarked([])
    },
  })
  useEffect(() => {
    if (!editSplitId || !editSplit.data || editInitialized.current) return
    editInitialized.current = true
    setName(editSplit.data.name)
    setFillRest(false)
    expand.mutate()
  }, [editSplitId, editSplit.data, expand.mutate])
  const previewMutation = useMutation({
    mutationFn: async () => {
      const partitionsBody = { train: [] as string[], val: [] as string[], test: [] as string[] }
      for (const [id, part] of Object.entries(assigned)) partitionsBody[part].push(id)
      const method =
        manual && !fillRest ? "manual" : manual && Object.keys(assigned).length ? "hybrid" : "random"
      const sourceSelections = editSplitId
        ? [...new Set(rows.map((item) => item.source_id))].map((sourceId) => {
            const source = sources.find((item) => item.id === sourceId)
            if (!source) throw new Error("数据来源已变化，请重新打开划分")
            return {
              source_id: sourceId,
              expected_revision: source.revision,
              include_all: false,
              battery_ids: rows.filter((item) => item.source_id === sourceId).map((item) => item.id),
            }
          })
        : Object.values(selection).map((item) =>
            item.include_all && manual
              ? {
                  ...item,
                  include_all: false,
                  battery_ids: rows
                    .filter((battery) => battery.source_id === item.source_id)
                    .map((battery) => battery.id),
                  excluded_battery_ids: [],
                }
              : item,
          )
      const body: SplitWrite = {
        name: name.trim() || "新数据集",
        source_selections: logicalDatasetId ? [] : sourceSelections,
        ...(logicalDatasetId ? { logical_dataset_id: logicalDatasetId } : {}),
        method,
        ...(method === "manual"
          ? {}
          : { ratios: { train: train / 100, val: val / 100, test: (100 - train - val) / 100 }, seed }),
        partitions: partitionsBody,
      }
      const result = await api.previewSplit(body)
      return {
        body,
        counts: result.counts,
        execution_ready: result.execution_ready,
        resolution: result.resolution,
      }
    },
    onSuccess: (result) => {
      setPreview(result)
      if (!name.trim()) setName("实验数据集")
      setStep(2)
    },
  })
  const save = useMutation({
    mutationFn: () => {
      if (!preview || !name.trim()) throw new Error("请填写名称并预览划分")
      const body = { ...preview.body, name: name.trim() }
      return editSplitId && editSplit.data
        ? api.updateSplit(editSplitId, { ...body, expected_revision: editSplit.data.revision })
        : api.createSplit(body)
    },
    onSuccess: (split) => {
      client.setQueryData(["split", split.id], split)
      client.invalidateQueries({ queryKey: ["splits"] })
      client.invalidateQueries({ queryKey: ["sources"] })
      if (!logicalDatasetId && !editSplitId) setSelection({})
      navigate(`/data?view=datasets&open=${split.id}`)
    },
  })
  const filtered = rows.filter((item) => item.file_name.toLowerCase().includes(search.toLowerCase()))
  const visible = filtered.slice((page - 1) * 60, page * 60)
  function assign(ids: string[], part: "train" | "val" | "test" | "auto") {
    setAssigned((old) => {
      const next = { ...old }
      for (const id of ids) {
        if (part === "auto") delete next[id]
        else next[id] = part
      }
      return next
    })
  }
  const incompleteManual = manual && !fillRest && Object.keys(assigned).length !== total
  const previewDisabledReason = !total
    ? "请先选择电池"
    : expand.isPending
      ? "正在载入电池成员"
      : incompleteManual
        ? "请为所有电池指定分组"
        : undefined
  const steps = ["选择电池", "设置分组", "预览保存"]
  return (
    <>
      <PageHeader
        title={editSplitId ? "编辑数据集" : "新建数据集"}
        description={
          editSplitId
            ? "调整已有数据集的分组并保存为新版本。"
            : "选择电池、设定分组并查看后端计算的实际数量。"
        }
        actions={
          <Button variant="outline" onClick={close}>
            返回
          </Button>
        }
      />
      <nav aria-label="创建划分步骤" className="mb-6 flex flex-wrap items-center gap-1">
        {steps.map((label, index) => (
          <div className="flex items-center" key={label}>
            {index > 0 && <span className="mx-1 h-px w-4 bg-border sm:w-6" aria-hidden="true" />}
            <button
              type="button"
              aria-current={step === index ? "step" : undefined}
              disabled={index > step || (Boolean(editSplitId) && index === 0)}
              onClick={() => setStep(index)}
              className={cn(
                "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors",
                step === index
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "flex size-5 items-center justify-center rounded-full border text-[11px] tabular-nums",
                  step > index
                    ? "border-primary bg-primary text-primary-foreground"
                    : step === index
                      ? "border-primary text-primary"
                      : "border-border",
                )}
              >
                {step > index ? <Check className="size-3" aria-hidden="true" /> : index + 1}
              </span>
              {label}
            </button>
          </div>
        ))}
      </nav>
      <ErrorNotice
        error={
          sourcesQuery.error ??
          logicalDataset.error ??
          editSplit.error ??
          expand.error ??
          previewMutation.error ??
          save.error
        }
      />
      {logicalDatasetId && logicalDataset.data?.stale && (
        <Alert className="border-destructive/30 bg-destructive/10 [&>svg]:text-destructive">
          <CircleAlert aria-hidden="true" />
          <AlertDescription className="text-destructive">
            逻辑数据集使用的物理数据源已更新。请返回电池视图重新保存逻辑数据集后再创建数据集。
          </AlertDescription>
        </Alert>
      )}
      {step === 0 && (
        <BatteryExplorer
          selection={selection}
          setSelection={setSelection}
          allowLogicalDataset={false}
          createSplitPath={null}
          onContinue={() => setStep(1)}
          datasetDescriptions={datasetDescriptions}
        />
      )}
      {step === 1 && (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">{total.toLocaleString()} 个已选电池</h2>
              {logicalDataset.data && (
                <p className="text-xs text-muted-foreground">来自逻辑数据集：{logicalDataset.data.name}</p>
              )}
            </div>
            <fieldset className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]">
              <legend className="sr-only">分组方式</legend>
              <button
                type="button"
                aria-pressed={!manual}
                onClick={() => setManual(false)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                  !manual
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                按比例
              </button>
              <button
                type="button"
                aria-pressed={manual}
                disabled={expand.isPending}
                onClick={() => expand.mutate()}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                  manual
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {expand.isPending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                指定部分电池
              </button>
            </fieldset>
          </div>
          {!manual && (
            <>
              <p className="text-sm text-muted-foreground">
                默认按比例随机分配，相关电池会保持在同一分组；最终数量以后端计算结果为准。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">常用比例</span>
                {[
                  [70, 15],
                  [80, 10],
                  [80, 0],
                ].map(([a, b]) => (
                  <Button
                    key={`${a}-${b}`}
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTrain(a)
                      setVal(b)
                    }}
                  >
                    {a}/{b}/{100 - a - b}
                  </Button>
                ))}
              </div>
              <div className="flex flex-col gap-5">
                <RatioBar values={{ train, val, test: 100 - train - val }} />
                <div className="grid gap-5 sm:grid-cols-2">
                  <RatioSlider
                    id="train-ratio"
                    label="训练集"
                    value={train}
                    max={100}
                    onChange={(next) => {
                      setTrain(next)
                      if (val > 100 - next) setVal(100 - next)
                    }}
                  />
                  <RatioSlider
                    id="val-ratio"
                    label="验证集"
                    value={val}
                    max={100 - train}
                    onChange={setVal}
                  />
                </div>
                <div className="flex max-w-xs flex-col gap-1.5">
                  <label htmlFor="split-seed" className="text-sm font-medium">
                    随机种子
                  </label>
                  <Input
                    id="split-seed"
                    type="number"
                    min={0}
                    max={4294967295}
                    value={seed}
                    onChange={(event) => setSeed(Number(event.target.value))}
                  />
                  <p className="text-xs text-muted-foreground">固定随机种子可以复现相同分组。</p>
                </div>
              </div>
            </>
          )}
          {manual && (
            <>
              <label htmlFor="fill-rest" className="flex w-fit items-center gap-2 text-sm">
                <Checkbox
                  id="fill-rest"
                  aria-label="未指定电池按比例分配"
                  checked={fillRest}
                  onChange={(event) => setFillRest(event.target.checked)}
                />
                未指定电池按比例分配
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative w-full sm:max-w-xs">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    aria-label="搜索电池成员"
                    placeholder="搜索文件名…"
                    className="pl-8"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value)
                      setPage(1)
                    }}
                  />
                </div>
                <span className="ml-auto text-xs text-muted-foreground">
                  已指定 {Object.keys(assigned).length} / {rows.length}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="wizard-select-page"
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <IndeterminateCheckbox
                    id="wizard-select-page"
                    label="选择本页电池"
                    checked={visible.length > 0 && visible.every((item) => marked.includes(item.id))}
                    indeterminate={
                      !visible.every((item) => marked.includes(item.id)) &&
                      visible.some((item) => marked.includes(item.id))
                    }
                    onChange={(checked) =>
                      setMarked((old) =>
                        checked
                          ? [...new Set([...old, ...visible.map((item) => item.id)])]
                          : old.filter((id) => !visible.some((item) => item.id === id)),
                      )
                    }
                  />
                  选择本页
                </label>
                <span className="ml-2 text-xs text-muted-foreground">指定为</span>
                {partitions.map((part) => (
                  <Button
                    size="sm"
                    variant="outline"
                    key={part}
                    disabled={!marked.length}
                    title={!marked.length ? "请先勾选电池" : undefined}
                    onClick={() => {
                      assign(marked, part)
                      setMarked([])
                    }}
                  >
                    {partLabel[part]}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!marked.length}
                  title={!marked.length ? "请先勾选电池" : undefined}
                  onClick={() => {
                    assign(marked, "auto")
                    setMarked([])
                  }}
                >
                  取消指定
                </Button>
                <span className="ml-auto text-xs text-muted-foreground">已勾选 {marked.length} 个</span>
              </div>
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 w-12 bg-muted/40 px-3">
                        <span className="sr-only">选择</span>
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        电池文件
                      </TableHead>
                      <TableHead className="h-9 w-40 bg-muted/40 px-3 text-xs text-muted-foreground">
                        分组
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="px-3 py-2">
                          <Checkbox
                            aria-label={`选择 ${item.file_name}`}
                            checked={marked.includes(item.id)}
                            onChange={(event) =>
                              setMarked((old) =>
                                event.target.checked ? [...old, item.id] : old.filter((id) => id !== item.id),
                              )
                            }
                          />
                        </TableCell>
                        <TableCell className="px-3 py-2 font-mono text-xs">{item.file_name}</TableCell>
                        <TableCell className="px-3 py-2">
                          <NativeSelect
                            aria-label={`分配 ${item.file_name}`}
                            size="sm"
                            value={assigned[item.id] ?? "auto"}
                            onChange={(event) =>
                              assign([item.id], event.target.value as "train" | "val" | "test" | "auto")
                            }
                          >
                            <NativeSelectOption value="auto">按比例</NativeSelectOption>
                            <NativeSelectOption value="train">训练集</NativeSelectOption>
                            <NativeSelectOption value="val">验证集</NativeSelectOption>
                            <NativeSelectOption value="test">测试集</NativeSelectOption>
                          </NativeSelect>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {filtered.length > 60 && (
                <Pager page={page} size={60} total={filtered.length} onChange={setPage} />
              )}
            </>
          )}
        </div>
      )}
      {step === 2 && preview && (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
          <Field>
            <FieldLabel htmlFor="split-name">数据集名称</FieldLabel>
            <Input
              id="split-name"
              maxLength={200}
              className="max-w-md"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <div className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap gap-x-10 gap-y-3">
              {partitions.map((part) => (
                <div key={part}>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className={cn("size-2 rounded-full", partitionColor[part])} aria-hidden="true" />
                    {partLabel[part]}
                  </div>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums">
                    {preview.counts[part].toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
            <div className="mt-4">
              <RatioBar values={preview.counts} />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">保存后划分成员和预计算统计会随该版本保留。</p>
          {!preview.execution_ready && (
            <Alert className="border-warning/30 bg-warning/10 [&>svg]:text-warning">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="text-warning">
                当前分组包含空集合，仍可保存用于统计，但不能用于训练。请返回调整分组。
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
      <footer className="mx-auto mt-8 flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <Button
          variant="outline"
          disabled={step === 0 || Boolean(editSplitId)}
          title={editSplitId ? "编辑已有数据集时不能重新选择电池" : step === 0 ? "已经是第一步" : undefined}
          onClick={() => setStep(step - 1)}
        >
          上一步
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          {step < 2 && (
            <span className="text-xs text-muted-foreground">已选 {total.toLocaleString()} 个</span>
          )}
          {step === 0 ? (
            total === 0 ? (
              <Button disabled title="请先选择电池">
                设置分组
              </Button>
            ) : null
          ) : step === 1 ? (
            <Button
              disabled={!total || expand.isPending || incompleteManual || previewMutation.isPending}
              title={previewDisabledReason}
              onClick={() => previewMutation.mutate()}
            >
              {previewMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              预览划分
            </Button>
          ) : (
            <Button
              disabled={!name.trim() || save.isPending}
              title={name.trim() ? undefined : "请填写数据集名称"}
              onClick={() => save.mutate()}
            >
              {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {editSplitId ? "保存新版本" : "保存数据集"}
            </Button>
          )}
        </div>
      </footer>
    </>
  )
}
