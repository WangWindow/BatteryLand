import { useRef } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** A compact native file picker with the chosen file shown beside the button. */
export function FileField({
  id,
  label,
  accept,
  file,
  onChange,
  description,
}: {
  id: string
  label: string
  accept: string
  file: File | null
  onChange: (file: File | null) => void
  description?: string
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
        {file && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            移除
          </Button>
        )}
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
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  )
}
