import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { Empty, ErrorNotice, Loading, Modal, Pager } from "@/components/common"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { AvailabilityTag } from "@/features/data-workbench/battery-explorer"
import { useDebouncedValue } from "@/lib/use-debounced-value"
import { cn } from "@/lib/utils"
import { ApiError, api } from "../../api/client"
import type { FederatedPreviewClient, FederatedSplit, Split } from "../../api/types"
import { date, number } from "../../lib/format"
import { qk } from "../../lib/query-keys"
import { labelRangeText, methodLabels, storedPreviewBody } from "./model"

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-[13px] break-words tabular-nums">{children}</dd>
    </div>
  )
}

/** Client rows from the stored payload, joined with the label statistics the preview endpoint reproduces. */
function ClientTable({
  clients,
  stats,
  selected,
  onSelect,
}: {
  clients: NonNullable<FederatedSplit["payload"]>["clients"]
  stats: Map<string, FederatedPreviewClient> | null
  selected: string | null
  onSelect: (name: string) => void
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>客户端</TableHead>
            <TableHead numeric>成员数</TableHead>
            <TableHead numeric>有标签</TableHead>
            <TableHead className="text-right" title="寿命标签：最小 / 中位 / 最大">
              最小 / 中位 / 最大
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {clients.map((client) => {
            const stat = stats?.get(client.name)
            return (
              <TableRow
                key={client.name}
                aria-selected={selected === client.name}
                className={cn("cursor-pointer", selected === client.name && "bg-muted/60")}
                onClick={() => onSelect(client.name)}
              >
                <TableCell>
                  <button
                    type="button"
                    className={cn(
                      "text-sm hover:text-primary",
                      selected === client.name ? "font-semibold" : "font-medium",
                    )}
                  >
                    {client.name}
                  </button>
                </TableCell>
                <TableCell numeric>{number(client.files.length)}</TableCell>
                <TableCell numeric>{stat ? number(stat.labelled_count) : "—"}</TableCell>
                <TableCell numeric className="font-mono text-xs">
                  {stat ? labelRangeText(stat.labels) : "—"}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

/** Detail modal: generation facts, per-client sizes and label statistics, and paged member browsing. */
export function FederatedSplitDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const splitQuery = useQuery({
    queryKey: qk.federatedSplit(id),
    queryFn: ({ signal }) => api.federatedSplit(id, signal),
  })
  const split = splitQuery.data

  // The preview endpoint reproduces the stored partition from the base split and stored parameters.
  const previewBody = split ? storedPreviewBody(split) : null
  const statsQuery = useQuery({
    queryKey: qk.federatedSplitStats(id),
    enabled: Boolean(previewBody),
    queryFn: () => api.previewFederatedSplit(previewBody as NonNullable<typeof previewBody>),
  })
  const stats =
    statsQuery.data && Array.isArray(statsQuery.data.clients)
      ? new Map<string, FederatedPreviewClient>(
          statsQuery.data.clients.map((client) => [client.name, client]),
        )
      : null

  // Only a lookup of the base split itself may say that it is gone: the list of
  // split summaries covers a page, and its absence there proves nothing.
  const baseSplitId = split?.base_split_id ?? null
  const baseSplitQuery = useQuery({
    queryKey: qk.split(baseSplitId),
    enabled: Boolean(baseSplitId),
    queryFn: ({ signal }) => api.split(baseSplitId as string, signal),
    retry: false,
  })
  const baseSplitNotFound = baseSplitQuery.error instanceof ApiError && baseSplitQuery.error.status === 404
  const baseSplit: Split | null = baseSplitQuery.isError ? null : (baseSplitQuery.data ?? null)

  const [selected, setSelected] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const debouncedSearch = useDebouncedValue(search)
  const membersQuery = useQuery({
    queryKey: qk.federatedSplitMembers(id, selected, page, debouncedSearch),
    enabled: Boolean(selected),
    queryFn: ({ signal }) => api.federatedSplitMembers(id, selected as string, page, debouncedSearch, signal),
    placeholderData: keepPreviousData,
  })

  function selectClient(name: string) {
    setSelected((current) => (current === name ? current : name))
    setPage(1)
    setSearch("")
  }

  return (
    <Modal
      title={split ? `${split.name}（${split.dataset}）` : "联邦划分详情"}
      onClose={onClose}
      extraWide
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">把训练成员分给多个客户端的联邦数据输入。</span>
          <div className="flex flex-wrap gap-2">
            {split && (
              <Button asChild variant="outline">
                <Link to={`/experiments/new?task=federated&federated_split=${encodeURIComponent(split.id)}`}>
                  用于新建实验
                </Link>
              </Button>
            )}
            <Button onClick={onClose}>关闭</Button>
          </div>
        </div>
      }
    >
      {splitQuery.isPending ? (
        <Loading />
      ) : splitQuery.isError ? (
        <ErrorNotice error={splitQuery.error} />
      ) : split ? (
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <Fact label="生成方式">{methodLabels[split.method]}</Fact>
            <Fact label="随机种子">{number(split.seed)}</Fact>
            {split.ratio != null && <Fact label="保留比例">{split.ratio}</Fact>}
            {split.alpha != null && <Fact label="Alpha">{split.alpha}</Fact>}
            <Fact label="客户端 / 训练成员">
              {number(split.counts.clients)} / {number(split.counts.members)}
            </Fact>
            <Fact label="验证 / 测试">
              {number(split.counts.val)} / {number(split.counts.test)}
            </Fact>
            <Fact label="基础划分">
              {baseSplit ? (
                <Link
                  to={`/data?view=datasets&open=${encodeURIComponent(split.base_split_id ?? "")}`}
                  className="text-primary hover:underline"
                >
                  {baseSplit.name} · v{split.base_split_version}
                </Link>
              ) : baseSplitNotFound ? (
                <span className="text-muted-foreground">已删除</span>
              ) : (
                "—"
              )}
            </Fact>
            <Fact label="创建时间">{date(split.created_at)}</Fact>
          </dl>

          <section aria-label="客户端" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold">客户端</h3>
              {statsQuery.isFetching && !statsQuery.isError && (
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="统计中" />
              )}
            </div>
            <ClientTable
              clients={split.payload?.clients ?? []}
              stats={stats}
              selected={selected}
              onSelect={selectClient}
            />
            {statsQuery.isError && split.base_split_id && (
              <p className="text-xs text-muted-foreground">
                标签统计依赖基础划分，当前基础划分不可用，仅显示成员数量。点一个客户端查看其成员。
              </p>
            )}
          </section>

          {selected && (
            <section
              aria-label={`${selected} 的成员`}
              className="flex flex-col gap-3 border-t border-border pt-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{selected} 的成员</h3>
                <SearchField
                  label={`搜索 ${selected} 的成员`}
                  className="sm:w-56 sm:max-w-none"
                  iconClassName="size-3.5"
                  placeholder="搜索文件名…"
                  value={search}
                  onChange={(value) => {
                    setSearch(value)
                    setPage(1)
                  }}
                />
              </div>
              {membersQuery.isPending ? (
                <Loading label="正在加载成员" />
              ) : membersQuery.isError ? (
                <ErrorNotice error={membersQuery.error} />
              ) : !membersQuery.data?.items.length ? (
                <p className="text-sm text-muted-foreground">
                  {debouncedSearch ? "没有匹配的成员。" : "该客户端暂无成员。"}
                </p>
              ) : (
                <>
                  <div className="overflow-hidden rounded-lg border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead>文件名</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {membersQuery.data.items.map((battery) => (
                          <TableRow key={battery.id}>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <span className="max-w-[480px] truncate font-mono text-xs">
                                  {battery.file_name}
                                </span>
                                {battery.availability !== "available" && (
                                  <AvailabilityTag availability={battery.availability} />
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {(membersQuery.data.total ?? 0) > membersQuery.data.page_size && (
                    <Pager
                      page={page}
                      size={membersQuery.data.page_size}
                      total={membersQuery.data.total}
                      onChange={setPage}
                    />
                  )}
                </>
              )}
            </section>
          )}
          {!selected && !splitQuery.isPending && split.payload?.clients.length === 0 && (
            <Empty title="该划分没有任何客户端" />
          )}
        </>
      ) : null}
    </Modal>
  )
}
