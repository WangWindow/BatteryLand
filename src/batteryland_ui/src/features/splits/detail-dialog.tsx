import { useMutation, useQuery } from "@tanstack/react-query"
import { Download, Loader2, Trash2, TriangleAlert } from "lucide-react"
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { api, download } from "@/api/client"
import type { Split } from "@/api/types"
import { AvailabilityTag } from "@/components/availability-tag"
import { Details, Empty, ErrorNotice, Loading, Modal, Pager } from "@/components/common"
import { SearchField, TotalCount } from "@/components/list-toolbar"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { date, partitions, partLabel } from "@/lib/format"
import { qk } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import {
  memberPartitionMap,
  type PartitionScope,
  partitionColor,
  providerPartitionMembers,
  resolutionLabel,
} from "./model"
import { Statistics } from "./statistics"

export function SplitDetails({
  id,
  close,
  onDelete,
}: {
  id: string
  close: () => void
  onDelete: (split: Split) => void
}) {
  const navigate = useNavigate()
  const split = useQuery({ queryKey: qk.split(id), queryFn: ({ signal }) => api.split(id, signal) })
  const sources = useQuery({ queryKey: qk.sources(), queryFn: ({ signal }) => api.sources(signal) })
  const [partition, setPartition] = useState<PartitionScope>("all"),
    [page, setPage] = useState(1),
    [showMembers, setShowMembers] = useState(false),
    [memberSearch, setMemberSearch] = useState("")
  const members = useQuery({
    queryKey: qk.splitMembers(id, partition, page, memberSearch),
    enabled: showMembers,
    queryFn: ({ signal }) =>
      api.splitMembers(id, partition === "all" ? undefined : partition, page, memberSearch, signal),
  })
  const memberPartitions = useMemo(() => memberPartitionMap(split.data?.payload), [split.data?.payload])
  const manifestMemberNames = (partition === "all" ? partitions : [partition]).flatMap((item) =>
    providerPartitionMembers(split.data?.payload, item),
  )
  const partitionIssues = (split.data?.resolution.issues ?? []).filter(
    (issue) => issue.status !== "empty_partition" && manifestMemberNames.includes(issue.file_name),
  )
  const visiblePartitionIssues = partitionIssues.filter((issue) =>
    issue.file_name.toLocaleLowerCase().includes(memberSearch.trim().toLocaleLowerCase()),
  )
  const unavailableOnPage =
    members.data?.items.filter((item) => item.availability !== "available").length ?? 0
  const visibleProblemCount = unavailableOnPage + visiblePartitionIssues.length
  const totalMembers = partitions.reduce((total, item) => total + (split.data?.counts[item] ?? 0), 0)
  function selectPartition(next: PartitionScope) {
    setPartition(next)
    setPage(1)
  }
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
        <>
          <Button variant="outline" onClick={close}>
            关闭
          </Button>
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
          <Button
            variant="destructive"
            disabled={split.data?.read_only}
            title={split.data?.read_only ? "内置数据集为只读，不能删除" : undefined}
            onClick={() => split.data && onDelete(split.data)}
          >
            <Trash2 aria-hidden="true" />
            删除数据集
          </Button>
        </>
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
            <Statistics
              statistics={split.data.statistics}
              scope={partition}
              onScopeChange={selectPartition}
            />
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
                      与上方统计范围同步；异常成员会标出原因和来源位置。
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
                  {(["all", ...partitions] as const).map((item) => {
                    const active = partition === item
                    const count = item === "all" ? totalMembers : (split.data?.counts[item] ?? 0)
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
                        onClick={() => selectPartition(item)}
                        type="button"
                      >
                        {item === "all" ? "全部" : partLabel[item]}
                        <span className="font-mono text-[11px] tabular-nums">{count.toLocaleString()}</span>
                      </button>
                    )
                  })}
                </fieldset>
                <div className="flex flex-wrap items-center gap-3">
                  <SearchField
                    label="搜索电池成员"
                    iconClassName="size-3.5"
                    placeholder="按文件名或路径搜索…"
                    value={memberSearch}
                    onChange={(value) => {
                      setMemberSearch(value)
                      setPage(1)
                    }}
                  />
                  <TotalCount total={members.data?.total} suffix="项匹配" />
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
                              <TableHead numeric className="w-14">
                                #
                              </TableHead>
                              <TableHead>电池文件</TableHead>
                              <TableHead>分组</TableHead>
                              <TableHead>数据来源</TableHead>
                              <TableHead>状态</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {members.data.items.map((item, index) => {
                              const memberPartition = memberPartitions.get(item.id)
                              return (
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
                                  <TableCell numeric className="font-mono text-xs text-muted-foreground">
                                    {((page - 1) * 100 + index + 1).toLocaleString()}
                                  </TableCell>
                                  <TableCell className="whitespace-normal">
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
                                  <TableCell>
                                    {memberPartition ? (
                                      <Badge
                                        variant="outline"
                                        className="h-5 gap-1 rounded-full px-2 text-[11px] font-medium"
                                      >
                                        <span
                                          className={cn(
                                            "size-1.5 rounded-full",
                                            partitionColor[memberPartition],
                                          )}
                                          aria-hidden="true"
                                        />
                                        {partLabel[memberPartition]}
                                      </Badge>
                                    ) : (
                                      <span className="text-muted-foreground">—</span>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-muted-foreground">
                                    {sources.data?.items.find((source) => source.id === item.source_id)
                                      ?.name ?? "未知来源"}
                                  </TableCell>
                                  <TableCell>
                                    <AvailabilityTag availability={item.availability} />
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    ) : visiblePartitionIssues.length === 0 ? (
                      <Empty
                        title={
                          memberSearch
                            ? "没有匹配的电池文件"
                            : partition === "all"
                              ? "还没有已登记的电池成员"
                              : "此分组没有已登记的电池文件"
                        }
                      />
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
