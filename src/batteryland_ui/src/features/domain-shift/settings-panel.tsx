import { useId } from "react"
import type { DomainShiftCacheStatus, DomainShiftJob, DomainShiftModelOption } from "@/api/types"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"

export type SourceOption = { id: string; name: string; available_battery_count: number }

export function ModelSource({
  models,
  selectedModel,
  selectedCheckpoint,
  availableCheckpoints,
  onExperimentChange,
  onCheckpointChange,
}: {
  models: { isPending: boolean; data?: DomainShiftModelOption[] }
  selectedModel: DomainShiftModelOption | undefined
  selectedCheckpoint: DomainShiftModelOption["checkpoints"][number] | undefined
  availableCheckpoints: DomainShiftModelOption["checkpoints"]
  onExperimentChange: (value: string) => void
  onCheckpointChange: (value: string) => void
}) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="ds-model-title">
      <h3 id="ds-model-title" className="text-sm font-semibold">
        模型权重
      </h3>
      <Field>
        <FieldLabel htmlFor="ds-experiment">已完成实验</FieldLabel>
        <NativeSelect
          id="ds-experiment"
          aria-label="已完成实验"
          className="w-full"
          value={selectedModel?.experiment_id ?? ""}
          disabled={models.isPending || !models.data?.length}
          onChange={(event) => onExperimentChange(event.target.value)}
        >
          <NativeSelectOption value="">
            {models.isPending ? "加载已完成实验…" : "选择实验"}
          </NativeSelectOption>
          {models.data?.map((item) => (
            <NativeSelectOption key={item.experiment_id} value={item.experiment_id}>
              {item.name}
              {item.model_type ? ` · ${item.model_type}` : ""}
              {` · ${item.experiment_id}`}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      {models.data?.length === 0 && (
        <p className="text-xs text-muted-foreground">暂无已完成实验，请先完成预训练并保存模型权重。</p>
      )}
      {availableCheckpoints.length > 1 && (
        <Field>
          <FieldLabel htmlFor="ds-checkpoint">权重文件</FieldLabel>
          <NativeSelect
            id="ds-checkpoint"
            aria-label="权重文件"
            className="w-full"
            value={selectedCheckpoint?.id ?? ""}
            onChange={(event) => onCheckpointChange(event.target.value)}
          >
            {availableCheckpoints.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
                {item.run_id ? ` · ${item.run_id}` : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      {selectedCheckpoint && (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/20 p-2.5 text-xs">
          <p className="font-medium">权重：{selectedCheckpoint.name}</p>
          <p className="text-muted-foreground">运行编号：{selectedCheckpoint.run_id ?? "未登记运行编号"}</p>
          <p className="text-muted-foreground">
            权重路径：
            <code className="font-mono text-[11px] break-all">{selectedCheckpoint.relative_path}</code>
          </p>
        </div>
      )}
      {selectedCheckpoint?.reason && <p className="text-xs text-destructive">{selectedCheckpoint.reason}</p>}
      {selectedModel && selectedModel.checkpoints.length === 0 && (
        <p className="text-xs text-muted-foreground">该实验未找到完整权重文件，请先保存模型权重。</p>
      )}
    </section>
  )
}

export function DatasetChecklist({
  items,
  selected,
  blocked,
  onChange,
}: {
  items: SourceOption[]
  selected: string[]
  blocked: string[]
  onChange: (ids: string[]) => void
}) {
  const available = items.filter((item) => !blocked.includes(item.id))
  const allSelected = available.length > 0 && available.every((item) => selected.includes(item.id))
  const prefix = useId().replaceAll(":", "")
  const toggle = (id: string, checked: boolean) =>
    onChange(checked ? [...new Set([...selected, id])] : selected.filter((item) => item !== id))

  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1.5">
        <label htmlFor={`${prefix}-all`} className="flex cursor-pointer items-center gap-2 text-xs">
          <Checkbox
            id={`${prefix}-all`}
            checked={allSelected}
            disabled={!available.length}
            onChange={() => onChange(allSelected ? [] : available.map((item) => item.id))}
          />
          <span>全选</span>
        </label>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!selected.length}
          onClick={() => onChange([])}
        >
          清空
        </Button>
      </div>
      <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto p-1">
        {items.map((item) => {
          const disabled = blocked.includes(item.id)
          return (
            <label
              key={item.id}
              htmlFor={`${prefix}-${item.id}`}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-muted",
              )}
            >
              <Checkbox
                id={`${prefix}-${item.id}`}
                checked={selected.includes(item.id)}
                disabled={disabled}
                onChange={(event) => toggle(item.id, event.target.checked)}
              />
              <span className="min-w-0 flex-1 truncate" title={item.name}>
                {item.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.available_battery_count} 个电池
              </span>
            </label>
          )
        })}
        {!items.length && <p className="px-2 py-3 text-xs text-muted-foreground">暂无可用数据集。</p>}
      </div>
    </div>
  )
}

export function CacheStatus({
  cache,
  job,
  jobRunning,
}: {
  cache: { isPending: boolean; data?: DomainShiftCacheStatus }
  job: { data?: DomainShiftJob }
  jobRunning: boolean
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-[13px] font-semibold">特征缓存</strong>
        {cache.isPending ? (
          <span className="text-muted-foreground">正在检查…</span>
        ) : !cache.data ? (
          <span className="text-destructive">检查失败</span>
        ) : (
          <span className="text-muted-foreground">
            {cache.data.missing_files ? `还差 ${cache.data.missing_files} 个文件` : "已就绪"}
          </span>
        )}
      </div>
      {!cache.isPending && (
        <>
          <ul className="flex flex-col gap-1">
            {cache.data?.items.map((item) => (
              <li key={item.source_id} className="flex items-baseline justify-between gap-2">
                <span className="truncate">{item.name}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {item.cached_files}/{item.total_files}
                </span>
              </li>
            ))}
          </ul>
          {jobRunning && job.data && (
            <div
              role="progressbar"
              aria-label="特征提取进度"
              aria-valuemin={0}
              aria-valuemax={Math.max(job.data.total, 1)}
              aria-valuenow={job.data.done}
              className="h-1.5 overflow-hidden rounded-full bg-border"
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${Math.round((job.data.done / Math.max(job.data.total, 1)) * 100)}%` }}
              />
            </div>
          )}
          {job.data?.error && <p className="text-destructive">{job.data.error}</p>}
          {job.data?.failed.map(([sourceId, fileName, message]) => (
            <p key={`${sourceId}:${fileName}`} className="text-destructive">
              {sourceId}/{fileName}：{message}
            </p>
          ))}
        </>
      )}
    </div>
  )
}
