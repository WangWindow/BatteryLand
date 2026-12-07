import { useEffect, useId, useState } from "react"
import { type Data, isRecord } from "../lib/config-document"
import { configMateFields, configTitles } from "../lib/config-metadata"
import { CodeEditor } from "./code-editor"
import { Button } from "./ui/button"
import { Checkbox } from "./ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "./ui/field"
import { Input } from "./ui/input"
import { NativeSelect, NativeSelectOption } from "./ui/native-select"

export function MatePanel({
  value,
  devices,
  devicesLoading,
  devicesError,
  onRefreshDevices,
  onChange,
  onExtrasChange,
}: {
  value: Data
  devices: string[]
  devicesLoading: boolean
  devicesError: unknown
  onRefreshDevices?: () => void
  onChange: (key: string, value: unknown) => void
  onExtrasChange: (value: Data) => void
}) {
  const currentDevice = typeof value.device === "string" ? value.device : "auto"
  const supportedDevice = currentDevice === "auto" || /^cuda:\d+$/.test(currentDevice)
  const deviceOptions = [
    ...new Set([
      "auto",
      ...devices.filter((device) => /^cuda:\d+$/.test(device)),
      ...(supportedDevice && currentDevice !== "auto" ? [currentDevice] : []),
    ]),
  ]
  const extras = Object.fromEntries(Object.entries(value).filter(([key]) => !configMateFields.includes(key)))
  return (
    <>
      <div className="mb-4">
        <h2 className="text-base font-semibold">{configTitles.mate}</h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <FieldEditor
          label="随机种子"
          annotation="int"
          value={value.seed}
          onChange={(next) => onChange("seed", next)}
        />
        <FieldEditor
          label="训练轮数"
          annotation="int"
          value={value.epochs}
          onChange={(next) => onChange("epochs", next)}
        />
        <FieldEditor
          label="学习率"
          annotation="float"
          value={value.lr}
          onChange={(next) => onChange("lr", next)}
        />
        <FieldEditor
          label="运行标识"
          value={value.experiment}
          onChange={(next) => onChange("experiment", next)}
        />
        <Field>
          <FieldLabel htmlFor="config-device">计算设备</FieldLabel>
          <NativeSelect
            id="config-device"
            aria-label="计算设备"
            value={currentDevice}
            onChange={(event) => onChange("device", event.target.value)}
          >
            {deviceOptions.map((device) => (
              <NativeSelectOption key={device} value={device}>
                {device === "auto" ? "自动选择" : device}
              </NativeSelectOption>
            ))}
            {!supportedDevice && (
              <NativeSelectOption value={currentDevice}>{currentDevice}（平台不支持）</NativeSelectOption>
            )}
          </NativeSelect>
          {!supportedDevice && (
            <p className="text-xs text-destructive">平台只支持 auto 或 cuda:N，请更换计算设备。</p>
          )}
          {devicesLoading && <p className="text-xs text-muted-foreground">正在读取 GPU 列表…</p>}
          {!devicesLoading && !devicesError && devices.length === 0 && (
            <p className="text-xs text-muted-foreground">
              资源列表没有发现 GPU；自动选择会用 CPU 训练。节点上报 GPU 后会显示在这里。
            </p>
          )}
          {Boolean(devicesError) && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              无法读取 GPU 列表。
              {onRefreshDevices && (
                <Button variant="link" size="xs" onClick={onRefreshDevices}>
                  重试
                </Button>
              )}
            </div>
          )}
        </Field>
      </div>
      {Object.keys(extras).length > 0 && (
        <details className="mt-4 rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">高级运行参数</summary>
          <p className="mt-2 text-xs text-muted-foreground">未在表单中单独展示的字段，按 JSON 编辑。</p>
          <div className="mt-2">
            <JsonFieldEditor
              ariaLabel="其他运行参数"
              value={extras}
              onChange={(next) => {
                if (isRecord(next)) onExtrasChange(next)
              }}
            />
          </div>
        </details>
      )}
    </>
  )
}

export function FieldEditor({
  label,
  value,
  annotation,
  placeholder,
  hint,
  readOnly = false,
  onChange,
}: {
  label: string
  value: unknown
  annotation?: unknown
  placeholder?: string
  /** One line under the field explaining where a read-only value comes from. */
  hint?: string
  readOnly?: boolean
  onChange: (value: unknown) => void
}) {
  const id = useId()
  const type = inputType(annotation, value)
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {type === "boolean" ? (
        <Checkbox
          id={id}
          aria-label={label}
          checked={Boolean(value)}
          disabled={readOnly}
          onChange={(event) => onChange(event.target.checked)}
        />
      ) : type === "number" ? (
        <Input
          id={id}
          aria-label={label}
          type="number"
          placeholder={placeholder}
          disabled={readOnly}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
        />
      ) : type === "json" ? (
        <JsonFieldEditor ariaLabel={label} value={value} onChange={onChange} />
      ) : (
        <Input
          id={id}
          aria-label={label}
          placeholder={placeholder}
          disabled={readOnly}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
}

export function JsonFieldEditor({
  value,
  ariaLabel,
  onChange,
}: {
  value: unknown
  ariaLabel: string
  onChange: (value: unknown) => void
}) {
  const [draft, setDraft] = useState(() => safeJson(value))
  useEffect(() => setDraft(safeJson(value)), [value])
  return (
    <CodeEditor
      ariaLabel={ariaLabel}
      height="180px"
      language="json"
      onChange={(text) => {
        setDraft(text)
        try {
          onChange(JSON.parse(text))
        } catch {
          // Keep an incomplete JSON draft visible while the user edits it.
        }
      }}
      value={draft}
    />
  )
}

export function NameInput({
  id,
  value,
  required,
  takenNames,
  onCommit,
}: {
  id: string
  value: string
  required: boolean
  takenNames: Set<string>
  onCommit: (name: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState("")

  useEffect(() => {
    setDraft(value)
    setError("")
  }, [value])

  function commit() {
    const next = draft.trim()
    if (!next) {
      if (required) {
        setError("列表条目的名称不能为空。")
        return
      }
      setError("")
      onCommit("")
      return
    }
    if (next !== value && takenNames.has(next)) {
      setError("名称已被其他组件使用。")
      return
    }
    setError("")
    onCommit(next)
  }

  return (
    <>
      <Input
        id={id}
        aria-label="配置名称"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          setError("")
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit()
        }}
      />
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return "{}"
  }
}

function inputType(annotation: unknown, value: unknown): "number" | "boolean" | "json" | "text" {
  const hint = typeof annotation === "string" ? annotation.toLowerCase() : ""
  if (typeof value === "boolean" || hint.includes("bool")) return "boolean"
  if (typeof value === "number" || hint.includes("int") || hint.includes("float")) return "number"
  if (
    Array.isArray(value) ||
    (value !== null && typeof value === "object") ||
    hint.includes("dict") ||
    hint.includes("list")
  ) {
    return "json"
  }
  return "text"
}
