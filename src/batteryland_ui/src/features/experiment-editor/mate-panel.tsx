import { Button } from "../../components/ui/button"
import { Field, FieldLabel } from "../../components/ui/field"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { type Data, isRecord } from "../../lib/config-document"
import { configMateFields, configTitles } from "../../lib/config-metadata"
import { JsonFieldEditor } from "./json-field"
import { FieldEditor } from "./parameter-field"

/** 运行设置 (mate): seed, epochs, lr, run label, device plus advanced extras. */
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
