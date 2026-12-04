import { Download, GitCompareArrows, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { SectionHeader } from "@/components/battery-detail/panel"
import { Empty, Loading, Pager } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  baseFileName,
  type CartItem,
  type ClassificationRow,
  catalogCsv,
  formatCapacity,
  formatCount,
  formatLabel,
  PAGE_SIZE,
  SORT_OPTIONS,
  type SortKey,
  sortCells,
} from "./model"

function saveCsv(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function BatteryCatalog({
  cells,
  cart,
  loading,
  error,
  hasActiveFilters,
  onAdd,
  onRemove,
  onClearCart,
  onOpenFilters,
}: {
  cells: ClassificationRow[]
  cart: CartItem[]
  loading: boolean
  error: unknown
  hasActiveFilters: boolean
  onAdd: (cell: ClassificationRow) => void
  onRemove: (batteryId: string) => void
  onClearCart: () => void
  onOpenFilters: () => void
}) {
  const [sort, setSort] = useState<SortKey>("source")
  const [page, setPage] = useState(1)
  const sorted = useMemo(() => sortCells(cells, sort), [cells, sort])
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  const currentPage = Math.min(page, pages)
  const rows = sorted.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const lastCells = useRef(cells)
  const lastSort = useRef(sort)

  useEffect(() => {
    if (lastCells.current !== cells || lastSort.current !== sort) {
      lastCells.current = cells
      lastSort.current = sort
      setPage(1)
    }
  }, [cells, sort])

  const added = useMemo(() => new Set(cart.map((item) => item.batteryId)), [cart])

  return (
    <section className="mt-8" aria-labelledby="catalog-title">
      <SectionHeader
        id="catalog-title"
        title="电池目录"
        description="逐块加入待对比并打开电池详情；筛选和翻页不会清空已选。"
        actions={
          <>
            <label htmlFor="catalog-sort" className="flex items-center gap-2 text-xs text-muted-foreground">
              排序
              <NativeSelect
                id="catalog-sort"
                size="sm"
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
                aria-label="排序"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button
              variant="outline"
              size="sm"
              disabled={!sorted.length}
              onClick={() => saveCsv(catalogCsv(sorted), "BatteryLife-当前筛选目录.csv")}
              title={sorted.length ? "导出当前筛选的全部电池" : "筛选结果为空"}
            >
              <Download aria-hidden="true" />
              导出 CSV
            </Button>
          </>
        }
      />

      {loading ? (
        <Loading label="正在读取电池目录" />
      ) : !cells.length ? (
        <Empty
          title={
            error && !cells.length
              ? "电池目录暂不可用"
              : hasActiveFilters
                ? "没有符合筛选条件的电池"
                : "还没有已分析的电池"
          }
        >
          {error && !cells.length ? (
            <p className="text-sm text-muted-foreground">请稍后刷新页面重新读取目录。</p>
          ) : hasActiveFilters ? (
            <Button variant="outline" size="sm" onClick={onOpenFilters}>
              调整筛选
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">建立分析索引后，电池目录会随分析进度出现。</p>
          )}
        </Empty>
      ) : (
        <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
          {cart.length > 0 && (
            <div className="flex flex-col gap-2 border-b border-border bg-muted/25 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                  <GitCompareArrows className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  待对比 {formatCount(cart.length)} 块
                </span>
                <Button variant="ghost" size="xs" className="ml-auto" onClick={onClearCart}>
                  清空已选
                </Button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {cart.map((item) => (
                  <span
                    key={item.batteryId}
                    className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-background pr-1 pl-2 text-xs"
                  >
                    <Link
                      to={`/battery-detail?battery=${encodeURIComponent(item.batteryId)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="max-w-[260px] truncate hover:text-primary hover:underline"
                      title={`在新标签页打开 ${item.sourceName} / ${item.fileName}`}
                    >
                      {item.sourceName} / {baseFileName(item.fileName)}
                    </Link>
                    <button
                      type="button"
                      onClick={() => onRemove(item.batteryId)}
                      aria-label={`移除 ${item.sourceName} / ${item.fileName}`}
                      className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <TableHead>数据来源</TableHead>
                <TableHead>电池编号</TableHead>
                <TableHead>正极体系</TableHead>
                <TableHead className="text-right">标称容量 (Ah)</TableHead>
                <TableHead>电池形态</TableHead>
                <TableHead className="text-right">详细 cycle</TableHead>
                <TableHead>寿命标签</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">操作</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((cell) => {
                const isAdded = added.has(cell.battery_id)
                return (
                  <TableRow key={cell.battery_id}>
                    <TableCell className="text-muted-foreground">{cell.source_name}</TableCell>
                    <TableCell>
                      <Link
                        to={`/battery-detail?battery=${encodeURIComponent(cell.battery_id)}`}
                        className="font-medium text-primary hover:underline"
                        title={`打开 ${cell.file_name} 的电池详情`}
                      >
                        {baseFileName(cell.file_name)}
                      </Link>
                    </TableCell>
                    <TableCell>{cell.categories.cathode}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCapacity(cell.nominal_capacity_ah)}
                    </TableCell>
                    <TableCell>{cell.categories.form_factor}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(cell.cycle_count)}</TableCell>
                    <TableCell>
                      {cell.label == null ? (
                        <span className="text-muted-foreground">无标签</span>
                      ) : (
                        formatLabel(cell.label)
                      )}
                      {cell.label_beyond_detail && (
                        <Badge
                          variant="outline"
                          className="ml-1.5 border-warning/30 bg-warning/10 text-[10px] text-warning"
                          title={`详细曲线最大记录到 Cycle ${formatCount(cell.cycle_max)}`}
                        >
                          超出曲线
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant={isAdded ? "secondary" : "outline"}
                        size="sm"
                        disabled={isAdded}
                        onClick={() => onAdd(cell)}
                        aria-label={`${isAdded ? "已加入待对比" : "加入待对比"}：${cell.source_name} / ${cell.file_name}`}
                      >
                        {isAdded ? "已加入" : "加入待对比"}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <div className="px-3">
            <Pager page={currentPage} size={PAGE_SIZE} total={sorted.length} onChange={setPage} />
          </div>
        </div>
      )}
      {cells.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          导出包含当前筛选的全部电池，不限于本页；不含采样曲线或核验结果。
        </p>
      )}
    </section>
  )
}
