import { Button, Checkbox, FormControl, Select, TextInput } from "@primer/react"
import { useEffect, useState } from "react"
import type { Component } from "../api/types"
import { type Data, isRecord } from "../lib/config-document"
import { configMateFields, configTitles } from "../lib/config-metadata"
import { taskCapability } from "../lib/task-support"
import { CodeEditor } from "./code-editor"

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
      <div className="section-title">
        <h2>{configTitles.mate}</h2>
      </div>
      <div className="property-grid">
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
        <div className="property-field">
          <label className="property-label" htmlFor="config-device">
            计算设备
          </label>
          <Select
            id="config-device"
            value={currentDevice}
            onChange={(event) => onChange("device", event.target.value)}
          >
            {deviceOptions.map((device) => (
              <Select.Option key={device} value={device}>
                {device === "auto" ? "自动选择" : device}
              </Select.Option>
            ))}
            {!supportedDevice && (
              <Select.Option value={currentDevice}>{currentDevice}（平台不支持）</Select.Option>
            )}
          </Select>
          {!supportedDevice && (
            <p className="property-help error">平台只支持 auto 或 cuda:N，请更换计算设备。</p>
          )}
          {devicesLoading && <p className="property-help">正在读取 GPU 列表…</p>}
          {Boolean(devicesError) && (
            <p className="property-help">
              无法读取 GPU 列表。
              {onRefreshDevices && (
                <Button size="small" onClick={onRefreshDevices}>
                  重试
                </Button>
              )}
            </p>
          )}
        </div>
      </div>
      {Object.keys(extras).length > 0 && (
        <details className="property-advanced">
          <summary>高级运行参数</summary>
          <p className="subtle">未在表单中单独展示的字段，按 JSON 编辑。</p>
          <JsonFieldEditor
            label="其他运行参数"
            value={extras}
            onChange={(next) => {
              if (isRecord(next)) onExtrasChange(next)
            }}
          />
        </details>
      )}
    </>
  )
}

export function TaskPanel({
  value,
  components,
  onChange,
}: {
  value: Data
  components: Component[]
  onChange: (type: string) => void
}) {
  const type = typeof value.type === "string" ? value.type : ""
  const capability = taskCapability(type)
  const choices = components
    .filter((item) => item.scope === "task")
    .sort((left, right) => left.type.localeCompare(right.type))
  const known = choices.some((item) => item.type.toLowerCase() === type.toLowerCase())
  const selectedType = choices.find((item) => item.type.toLowerCase() === type.toLowerCase())?.type ?? type
  return (
    <>
      <div className="section-title">
        <div>
          <h2>{configTitles.task}</h2>
          <p className="subtle">任务决定平台如何执行这份配置。</p>
        </div>
        <span className={`task-badge ${capability.note ? "is-limited" : ""}`}>{capability.badge}</span>
      </div>
      <FormControl>
        <FormControl.Label>任务类型</FormControl.Label>
        <Select aria-label="任务类型" value={selectedType} onChange={(event) => onChange(event.target.value)}>
          {!known && type && <Select.Option value={type}>{type}（当前配置）</Select.Option>}
          {choices.map((item) => (
            <Select.Option key={item.id} value={item.type}>
              {taskCapability(item.type).label} · {item.type}
            </Select.Option>
          ))}
        </Select>
      </FormControl>
      {capability.note && (
        <div className="notice" role="status">
          {capability.note}
        </div>
      )}
    </>
  )
}

export function FieldEditor({
  label,
  value,
  annotation,
  placeholder,
  onChange,
}: {
  label: string
  value: unknown
  annotation?: unknown
  placeholder?: string
  onChange: (value: unknown) => void
}) {
  const type = inputType(annotation, value)
  return (
    <div className="property-field">
      <div className="property-label">{label}</div>
      {type === "boolean" ? (
        <Checkbox
          aria-label={label}
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
        />
      ) : type === "number" ? (
        <TextInput
          aria-label={label}
          type="number"
          placeholder={placeholder}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
        />
      ) : type === "json" ? (
        <JsonFieldEditor label={label} value={value} onChange={onChange} />
      ) : (
        <TextInput
          aria-label={label}
          placeholder={placeholder}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  )
}

export function JsonFieldEditor({
  label,
  value,
  onChange,
}: {
  label: string
  value: unknown
  onChange: (value: unknown) => void
}) {
  const [draft, setDraft] = useState(() => safeJson(value))
  useEffect(() => setDraft(safeJson(value)), [value])
  return (
    <CodeEditor
      ariaLabel={label}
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
      <TextInput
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
      {error && <p className="property-help error">{error}</p>}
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
