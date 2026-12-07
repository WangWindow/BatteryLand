import { TriangleAlert } from "lucide-react"
import type { Schema } from "@/api/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { partitions, partLabel } from "@/lib/format"
import { cn } from "@/lib/utils"
import { partitionColor } from "./model"
import { RatioBar } from "./ratios"

/** Final step of the split wizard: name the dataset and review the backend counts. */
export function PreviewStep({
  name,
  onNameChange,
  counts,
  executionReady,
}: {
  name: string
  onNameChange: (value: string) => void
  counts: Schema["SplitPreviewCounts"]
  executionReady: boolean
}) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="split-name">数据集名称</FieldLabel>
        <Input
          id="split-name"
          maxLength={200}
          className="max-w-md"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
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
              <p className="mt-0.5 text-lg font-semibold tabular-nums">{counts[part].toLocaleString()}</p>
            </div>
          ))}
        </div>
        <div className="mt-4">
          <RatioBar values={counts} />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">保存后划分成员和预计算统计会随该版本保留。</p>
      {!executionReady && (
        <Alert className="border-warning/30 bg-warning/10 [&>svg]:text-warning">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription className="text-warning">
            当前分组包含空集合，仍可保存用于统计，但不能用于训练。请返回调整分组。
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
