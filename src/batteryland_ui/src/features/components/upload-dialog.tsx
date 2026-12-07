import { Loader2 } from "lucide-react"
import { ErrorNotice, Modal } from "@/components/common"
import { FileField } from "@/components/file-field"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { categories } from "@/lib/format"

export function ComponentUploadDialog({
  allScopes,
  scope,
  onScopeChange,
  file,
  onFileChange,
  pending,
  error,
  onClose,
  onUpload,
}: {
  allScopes: string[]
  scope: string
  onScopeChange: (scope: string) => void
  file: File | null
  onFileChange: (file: File | null) => void
  pending: boolean
  error: unknown
  onClose: () => void
  onUpload: () => void
}) {
  return (
    <Modal
      title="上传组件"
      onClose={() => {
        if (!pending) onClose()
      }}
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={!file || !scope || pending}
            title={!file ? "请选择 Python 文件" : undefined}
            onClick={onUpload}
          >
            {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
            上传
          </Button>
        </>
      }
    >
      <ErrorNotice error={error} />
      <Field>
        <FieldLabel htmlFor="component-scope">组件类别</FieldLabel>
        <NativeSelect
          id="component-scope"
          value={scope || allScopes[0] || "model"}
          onChange={(event) => onScopeChange(event.target.value)}
        >
          {allScopes.map((item) => (
            <NativeSelectOption key={item} value={item}>
              {categories[item] ?? item}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <FileField id="component-file" label="Python 文件" accept=".py" file={file} onChange={onFileChange} />
    </Modal>
  )
}
