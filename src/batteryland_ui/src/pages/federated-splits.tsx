import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, Plus, Search, Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { Empty, ErrorNotice, Loading, Modal, PageHeader, Pager } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import type { FederatedSplit } from "../api/types"
import { FederatedSplitCreate } from "../features/federated-splits/create"
import { FederatedSplitDetail } from "../features/federated-splits/detail"
import { methodLabels } from "../features/federated-splits/model"
import { date, number } from "../lib/format"
import { useDebouncedValue } from "../lib/use-debounced-value"

/** 数据 group page: federated splits list, create view and detail modal. */
export default function FederatedSplitsPage() {
  const [params, setParams] = useSearchParams()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  // The query waits for typing to settle so it does not refetch per keystroke.
  const debouncedSearch = useDebouncedValue(search)
  const [deleteTarget, setDeleteTarget] = useState<FederatedSplit | null>(null)

  const query = useQuery({
    queryKey: ["federated-splits", page, debouncedSearch],
    queryFn: ({ signal }) => api.federatedSplits({ page, page_size: 30, q: debouncedSearch }, signal),
    placeholderData: keepPreviousData,
  })
  // Base split names for the list column; shared with the create view's picker.  The
  // summaries cover one page only, so an absent name never means the split is gone.
  const baseSplits = useQuery({
    queryKey: ["splits"],
    queryFn: ({ signal }) => api.splits({ page_size: 200 }, signal),
  })
  const baseSplitNames = useMemo(
    () => new Map((baseSplits.data?.items ?? []).map((split) => [split.id, split])),
    [baseSplits.data],
  )

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteFederatedSplit(id),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["federated-splits"] })
      if (query.data?.items.length === 1 && page > 1) setPage((current) => current - 1)
      setDeleteTarget(null)
    },
  })

  if (params.has("create"))
    return (
      <FederatedSplitCreate
        close={() => setParams({})}
        onCreated={(split) => setParams({ open: split.id })}
      />
    )

  return (
    <>
      <PageHeader
        title="联邦划分"
        description="把数据集的训练成员分给多个客户端，验证与测试共用。"
        actions={
          <Button onClick={() => setParams({ create: "1" })}>
            <Plus aria-hidden="true" />
            新建联邦划分
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索联邦划分"
            placeholder="搜索名称…"
            className="pl-8"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
          />
        </div>
      </div>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : !query.data?.items.length ? (
        <Empty title={search ? "没有匹配的联邦划分" : "还没有联邦划分"}>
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
                先在「电池与数据集」创建数据集，再把它的训练成员分给多个客户端。
              </p>
              <Button onClick={() => setParams({ create: "1" })}>新建联邦划分</Button>
            </>
          )}
        </Empty>
      ) : (
        <>
          <div className="mt-3 overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">数据集</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                    基础划分
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                    生成方式
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-right text-xs text-muted-foreground">
                    客户端
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-right text-xs text-muted-foreground">
                    成员
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">
                    创建时间
                  </TableHead>
                  <TableHead className="h-9 w-10 bg-muted/40 px-2" aria-label="操作" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((split) => {
                  const baseSplit = split.base_split_id ? baseSplitNames.get(split.base_split_id) : undefined
                  return (
                    <TableRow key={split.id}>
                      <TableCell className="px-4 py-3">
                        <button
                          type="button"
                          className="text-sm font-medium text-foreground hover:text-primary"
                          onClick={() => setParams({ open: split.id })}
                        >
                          {split.name}
                        </button>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-muted-foreground">{split.dataset}</TableCell>
                      <TableCell className="px-4 py-3">
                        {!split.base_split_id ? (
                          "—"
                        ) : (
                          <Link
                            to={`/data?view=datasets&open=${encodeURIComponent(split.base_split_id)}`}
                            className="text-muted-foreground hover:text-primary"
                          >
                            {baseSplits.isPending
                              ? "…"
                              : baseSplit
                                ? `${baseSplit.name} · v${split.base_split_version}`
                                : "基础划分"}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3">{methodLabels[split.method]}</TableCell>
                      <TableCell className="px-4 py-3 text-right tabular-nums">
                        {number(split.counts.clients)}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-right tabular-nums">
                        {number(split.counts.members)}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-muted-foreground">
                        {date(split.created_at)}
                      </TableCell>
                      <TableCell className="px-2 py-3 text-right">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`删除 ${split.name}`}
                          onClick={() => setDeleteTarget(split)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </TableCell>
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
        <FederatedSplitDetail id={params.get("open") ?? ""} onClose={() => setParams({})} />
      )}
      {deleteTarget && (
        <Modal
          title="删除联邦划分"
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
                删除联邦划分
              </Button>
            </div>
          }
        >
          <p>确定删除“{deleteTarget.name}”吗？此操作无法撤销。</p>
          <ErrorNotice error={remove.error} />
        </Modal>
      )}
    </>
  )
}
