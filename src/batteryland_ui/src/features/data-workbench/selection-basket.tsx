import { Plus, Trash2 } from "lucide-react"
import type { Battery, DataSource, Page } from "@/api/types"
import { ErrorNotice, Loading, Modal, Pager } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

/** Sticky summary shown while batteries are selected in the workbench. */
export function SelectionCartBar({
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

/** Modal listing the selected batteries and offering the follow-up actions. */
export function SelectionBasketDialog({
  selectedCount,
  sources,
  cartPage,
  onCartPageChange,
  cartPreview,
  onClose,
  onClear,
  onRemove,
  allowLogicalDataset,
  onSaveDataset,
}: {
  selectedCount: number
  sources: DataSource[]
  cartPage: number
  onCartPageChange: (page: number) => void
  cartPreview: { isPending: boolean; error?: unknown; data?: Page<Battery> }
  onClose: () => void
  onClear: () => void
  onRemove: (battery: Battery) => void
  allowLogicalDataset: boolean
  onSaveDataset: () => void
}) {
  return (
    <Modal
      title={`选择篮 · ${selectedCount.toLocaleString()} 个电池`}
      onClose={onClose}
      wide
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="outline" onClick={onClear}>
            清空选择
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={onClose}>
              继续选择
            </Button>
            {allowLogicalDataset && <Button onClick={onSaveDataset}>保存为逻辑数据集</Button>}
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
                  <TableHead>电池文件</TableHead>
                  <TableHead>物理数据集</TableHead>
                  <TableHead className="w-14">
                    <span className="sr-only">操作</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cartPreview.data?.items.map((battery) => (
                  <TableRow key={battery.id}>
                    <TableCell className="font-mono text-xs" title={battery.file_name}>
                      {battery.file_name}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {sources.find((item) => item.id === battery.source_id)?.name ?? battery.relative_key}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`移除 ${battery.file_name}`}
                        title="从选择篮移除"
                        onClick={() => onRemove(battery)}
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
              onChange={onCartPageChange}
            />
          )}
        </>
      )}
    </Modal>
  )
}
