import { Loader2 } from "lucide-react"
import type { DataSource, SelectionRow } from "@/api/types"
import { ErrorNotice, Modal } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { selectionItemCount } from "./model"

/** Save the current workbench selection as a logical dataset. */
export function CreateDatasetDialog({
  name,
  onNameChange,
  description,
  onDescriptionChange,
  selectedCount,
  selectionRows,
  sources,
  isSyncing,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  name: string
  onNameChange: (value: string) => void
  description: string
  onDescriptionChange: (value: string) => void
  selectedCount: number
  selectionRows: SelectionRow[]
  sources: DataSource[]
  isSyncing: boolean
  pending: boolean
  error: unknown
  onClose: () => void
  onSubmit: () => void
}) {
  return (
    <Modal
      title="保存逻辑数据集"
      onClose={() => {
        if (!pending) onClose()
      }}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={!name.trim() || selectedCount === 0 || isSyncing || pending}
            title={
              isSyncing
                ? "目录正在更新，请等待完成后再保存"
                : !name.trim()
                  ? "请填写逻辑数据集名称"
                  : undefined
            }
            onClick={onSubmit}
          >
            {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
            保存到数据库
          </Button>
        </div>
      }
    >
      <ErrorNotice error={error} />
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
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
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
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
        />
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground">
          将保存的成员
        </div>
        <div className="divide-y divide-border">
          {selectionRows.map((item) => {
            const source = sources.find((candidate) => candidate.id === item.source_id)
            const count = selectionItemCount(item, source?.available_battery_count ?? 0)
            return (
              <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm" key={item.source_id}>
                <span className="truncate">{source?.name ?? "已移除的数据集"}</span>
                <span className="font-mono text-xs tabular-nums">{count.toLocaleString()}</span>
              </div>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
