import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { api } from "@/api/client"
import type { Split } from "@/api/types"
import { Empty, Pager } from "@/components/common"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Toolbar } from "@/components/layout"
import { SearchField } from "@/components/list-toolbar"
import { QueryState } from "@/components/query-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { type DatasetDescriptionIndex, findDatasetDescription } from "@/lib/dataset-roots"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { SplitDetails } from "./detail-dialog"
import { SplitImport } from "./import-dialog"
import { splitRootAliases } from "./model"
import { SplitWizard } from "./wizard"

/** Dataset list, import entry and edit/create routing for the data workbench's dataset view. */
export function SplitWorkspace({ datasetDescriptions }: { datasetDescriptions?: DatasetDescriptionIndex }) {
  const [params, setParams] = useSearchParams()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [importOpen, setImportOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Split | null>(null)
  const query = useQuery({
    queryKey: qk.splitList(page, search),
    queryFn: ({ signal }) => api.splits({ page, page_size: 30, q: search }, signal),
    placeholderData: keepPreviousData,
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteSplit(id),
    onSuccess: () => {
      void invalidateQueries(client, qk.splitsPrefix())
      void invalidateQueries(client, qk.splitsSummary())
      void invalidateQueries(client, qk.sources())
      if (query.data?.items.length === 1 && page > 1) setPage((current) => current - 1)
      setDeleteTarget(null)
    },
  })
  const hasCustomDatasets = query.data?.items.some((item) => item.origin !== "builtin") ?? false
  if (params.has("create"))
    return (
      <SplitWizard
        logicalDatasetId={params.get("logical_dataset_id") ?? undefined}
        fromSelection={params.get("from_selection") === "1"}
        datasetDescriptions={datasetDescriptions}
      />
    )
  if (params.get("edit"))
    return (
      <SplitWizard editSplitId={params.get("edit") ?? undefined} datasetDescriptions={datasetDescriptions} />
    )
  return (
    <>
      <Toolbar>
        <SearchField
          label="搜索数据集"
          iconClassName="size-3.5"
          placeholder="搜索数据集名称…"
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
        />
        <div className="split-actions ml-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            导入 JSON
          </Button>
        </div>
      </Toolbar>
      <QueryState
        pending={query.isPending}
        error={query.error}
        empty={
          !query.data?.items.length ? (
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
          ) : undefined
        }
      >
        <div className="overflow-hidden rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>数据集</TableHead>
                <TableHead>版本</TableHead>
                <TableHead title="训练 / 验证 / 测试">训练 / 验证 / 测试</TableHead>
                {hasCustomDatasets && <TableHead>类型</TableHead>}
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data?.items.map((split) => {
                const description = findDatasetDescription(
                  datasetDescriptions,
                  splitRootAliases(split),
                  split.name,
                )
                return (
                  <TableRow key={split.id}>
                    <TableCell>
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
                    <TableCell className="font-mono text-xs">v{split.version}</TableCell>
                    <TableCell className="tabular-nums">
                      {split.counts.train} / {split.counts.val} / {split.counts.test}
                    </TableCell>
                    {hasCustomDatasets && (
                      <TableCell className="text-muted-foreground">
                        {split.origin === "builtin" ? "内置" : "自建"}
                      </TableCell>
                    )}
                    <TableCell className="text-right">
                      {split.execution_ready ? (
                        <Button variant="outline" size="sm" asChild>
                          <Link to={`/experiments/new?split=${encodeURIComponent(split.id)}`}>新建实验</Link>
                        </Button>
                      ) : (
                        <span className="flex flex-col items-end gap-0.5">
                          <Button variant="outline" size="sm" disabled title="数据集未就绪，不能用于训练。">
                            新建实验
                          </Button>
                          <span className="text-[11px] leading-tight text-muted-foreground">
                            数据集未就绪，不能用于训练。
                          </span>
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        {(query.data?.total ?? 0) > 30 && (
          <Pager page={page} size={30} total={query.data?.total ?? 0} onChange={setPage} />
        )}
      </QueryState>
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
        <ConfirmDialog
          title="删除数据集"
          description={
            <p>
              确定删除“{deleteTarget.name}
              ”吗？已被实验引用的版本会由后端保护，其余版本将删除。此操作无法撤销。
            </p>
          }
          confirmLabel="删除数据集"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate(deleteTarget.id)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </>
  )
}
