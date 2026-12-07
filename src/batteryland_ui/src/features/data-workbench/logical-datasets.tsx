import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { MoreHorizontal, Trash2 } from "lucide-react"
import { useState } from "react"
import { api } from "@/api/client"
import type { Page, Schema } from "@/api/types"
import { Details, Empty, ErrorNotice, Loading, Modal, Pager } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { date, display } from "@/lib/format"
import { qk } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { metadataValue } from "./model"

type LogicalDatasetsQuery = {
  isPending: boolean
  error: unknown
  data?: Page<Schema["LogicalDataset"]>
}

export function LogicalDatasetList({
  query,
  onOpen,
  onDelete,
  onCreateSplit,
}: {
  query: LogicalDatasetsQuery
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
                <TableHead>数据集</TableHead>
                <TableHead numeric>成员</TableHead>
                <TableHead>来源</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">操作</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.items.map((dataset) => (
                <TableRow key={dataset.id}>
                  <TableCell>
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
                  <TableCell numeric>{dataset.member_count.toLocaleString()}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {dataset.source_snapshot.length} 个来源
                  </TableCell>
                  <TableCell>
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
                  <TableCell className="text-right">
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

export function LogicalDatasetDetails({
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
    queryKey: qk.logicalDataset(id),
    queryFn: ({ signal }) => api.logicalDataset(id, signal),
  })
  const members = useQuery({
    queryKey: qk.logicalDatasetMembers(id, page),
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
                  <TableHead>电池文件</TableHead>
                  <TableHead>化学体系</TableHead>
                  <TableHead numeric>容量</TableHead>
                  <TableHead numeric>温度</TableHead>
                  <TableHead>文件状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.data?.items.map((battery) => (
                  <TableRow key={battery.id}>
                    <TableCell className="font-mono text-xs">{battery.file_name}</TableCell>
                    <TableCell>{display(battery.metadata.chemistry)}</TableCell>
                    <TableCell numeric>{metadataValue(battery.metadata.nominal_capacity_ah, "Ah")}</TableCell>
                    <TableCell numeric>{metadataValue(battery.metadata.temperature_c, "°C")}</TableCell>
                    <TableCell>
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
