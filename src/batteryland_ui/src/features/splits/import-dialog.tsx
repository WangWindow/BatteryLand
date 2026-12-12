import { useMutation, useQueryClient } from "@tanstack/react-query"
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react"
import { useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { api } from "@/api/client"
import { Details, ErrorNotice, Modal } from "@/components/common"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { resolutionLabel, uniqueIssues } from "./model"

function FileField({
  id,
  label,
  accept,
  file,
  onChange,
}: {
  id: string
  label: string
  accept: string
  file: File | null
  onChange: (file: File | null) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()}>
          选择文件
        </Button>
        <span className={cn("text-sm", file ? "text-foreground" : "text-muted-foreground")}>
          {file?.name ?? "未选择文件"}
        </span>
        <input
          ref={ref}
          id={id}
          type="file"
          accept={accept}
          aria-label={label}
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            onChange(event.target.files?.[0] ?? null)
            event.target.value = ""
          }}
        />
      </div>
    </div>
  )
}

export function SplitImport({ onClose }: { onClose: () => void }) {
  const client = useQueryClient(),
    navigate = useNavigate()
  const [file, setFile] = useState<File | null>(null)
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const preview = useMutation({
    mutationFn: (data: { file: File; bindings: Record<string, string> }) =>
      api.previewSplitImport(data.file, data.bindings),
  })
  const save = useMutation({
    mutationFn: () => {
      if (!file) throw new Error("请选择划分 JSON 文件")
      return api.importSplit(file, bindings)
    },
    onSuccess: (split) => {
      invalidateQueries(client, qk.splitsPrefix())
      invalidateQueries(client, qk.splitsSummary())
      onClose()
      navigate(`/data?view=datasets&open=${encodeURIComponent(split.id)}`)
    },
  })
  const issues = preview.data?.resolution.issues ?? []
  const ambiguous = issues.filter((issue) => issue.status === "ambiguous")
  const bindingComplete = ambiguous.every((issue) => Boolean(bindings[issue.file_name]))
  const canSave = Boolean(preview.data?.execution_ready && bindingComplete && !preview.isPending)
  return (
    <Modal
      title="导入训练数据集"
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={!canSave || save.isPending}
            title={canSave ? undefined : "先完成预览并处理所有重名文件"}
            onClick={() => save.mutate()}
          >
            {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            导入数据集
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">
        上传包含 dataset、train、val、test 的 JSON。系统会在所有已索引来源中匹配文件名。
      </p>
      <FileField
        id="split-import-file"
        label="划分 JSON"
        accept=".json,application/json"
        file={file}
        onChange={(next) => {
          setFile(next)
          setBindings({})
          preview.reset()
          if (next) preview.mutate({ file: next, bindings: {} })
        }}
      />
      <ErrorNotice error={preview.error ?? save.error} />
      {preview.data && (
        <>
          <Details
            values={{
              数据集: preview.data.name,
              电池数量: Object.values(preview.data.counts).reduce((sum, count) => sum + count, 0),
              匹配: preview.data.resolution.matched,
              重名待确认: preview.data.resolution.ambiguous,
              未找到: preview.data.resolution.missing,
            }}
          />
          {ambiguous.length > 0 && (
            <section className="flex flex-col gap-3" aria-label="确认同名文件来源">
              <div>
                <h3 className="text-sm font-semibold">确认重名文件</h3>
                <p className="text-xs text-muted-foreground">
                  每个文件名对应多个来源，请选择划分 JSON 实际指向的电池。
                </p>
              </div>
              {ambiguous.map((issue, index) => (
                <Field key={issue.file_name}>
                  <FieldLabel htmlFor={`split-binding-${index}`}>{issue.file_name}</FieldLabel>
                  <NativeSelect
                    id={`split-binding-${index}`}
                    aria-label={`选择 ${issue.file_name} 的匹配电池`}
                    disabled={preview.isPending}
                    value={bindings[issue.file_name] ?? ""}
                    onChange={(event) => {
                      const next = { ...bindings, [issue.file_name]: event.target.value }
                      setBindings(next)
                      if (file) preview.mutate({ file, bindings: next })
                    }}
                  >
                    <NativeSelectOption value="">选择来源…</NativeSelectOption>
                    {issue.candidates?.map((candidate) => (
                      <NativeSelectOption key={candidate.battery_id} value={candidate.battery_id}>
                        {candidate.source_name} · {candidate.relative_key}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ))}
            </section>
          )}
          {issues.some((issue) => issue.status !== "ambiguous") && (
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">需要修正的内容</h3>
              <ul className="list-disc pl-5 text-sm text-muted-foreground">
                {uniqueIssues(issues.filter((issue) => issue.status !== "ambiguous")).map((issue) => (
                  <li key={`${issue.file_name}-${issue.status}-${issue.partition ?? ""}`}>
                    {issue.file_name || issue.partition || "数据文件"} · {resolutionLabel(issue.status)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {preview.data.execution_ready ? (
            <Alert className="border-success/30 bg-success/10 py-2 [&>svg]:text-success">
              <CircleCheck aria-hidden="true" />
              <AlertDescription className="text-success">所有成员已唯一匹配，可以导入。</AlertDescription>
            </Alert>
          ) : (
            <Alert className="border-destructive/30 bg-destructive/10 py-2 [&>svg]:text-destructive">
              <CircleAlert aria-hidden="true" />
              <AlertDescription className="text-destructive">
                先处理重名、缺失文件或空分组后才能导入训练数据集。
              </AlertDescription>
            </Alert>
          )}
        </>
      )}
    </Modal>
  )
}
