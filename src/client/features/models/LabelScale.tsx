import { App, Button } from "antd"
import { Download, FileUp } from "lucide-react"
import { useRef } from "react"
import type { SourceModel } from "../../../contracts/http/transfer"
import { needsScale, sourceLabel } from "../../../contracts/http/weights"
import { download } from "../../ui/download"

interface Scale {
  mean: number
  scale: number
}

function readScale(input: unknown): Scale | undefined {
  if (!input || typeof input !== "object" || !("mean" in input) || !("scale" in input)) return
  const { mean, scale } = input
  if (typeof mean === "number" && Math.abs(mean) <= 1e9 && typeof scale === "number" && scale > 0 && scale <= 1e9)
    return { mean, scale }
}

function labelScale(run?: SourceModel) {
  if (!run || needsScale(run) || (run.external && run.external.state !== "ready")) return
  return readScale(run.external ?? run.labels)
}

export function LabelScale({ run }: { run: SourceModel }) {
  const transform = labelScale(run)
  if (!transform) return <span>暂无可用参数</span>
  const file = sourceLabel(run)
  return (
    <div className="model-line">
      <span>
        均值 {transform.mean} · 标准差 {transform.scale}
      </span>
      <Button
        type="link"
        size="small"
        icon={<Download size={14} />}
        onClick={() => download(`${file}-label-scaler.json`, JSON.stringify(transform, null, 2))}
      >
        下载缩放参数
      </Button>
    </div>
  )
}

/** Exchange only the two EOL regression values. A serialized Python scaler may contain executable code. */
export function ScaleInput({ source, onApply }: { source?: SourceModel; onApply: (value: Scale) => void }) {
  const { message } = App.useApp()
  const input = useRef<HTMLInputElement>(null)
  const values = labelScale(source)
  async function load(file: File) {
    try {
      if (file.size > 16384 || !file.name.toLowerCase().endsWith(".json")) throw new Error()
      const transform = readScale(JSON.parse(await file.text()))
      if (!transform) throw new Error()
      onApply(transform)
      message.success("已读取标签均值和标准差，请核对与当前权重是否匹配。")
    } catch {
      message.error("请使用不超过 16 KiB 的 JSON 文件，包含数值 mean 和正数 scale。")
    }
  }
  return (
    <div className="model-line">
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          if (file) void load(file)
        }}
      />
      <Button size="small" icon={<FileUp size={14} />} onClick={() => input.current?.click()}>
        从 JSON 读取
      </Button>
      {source && values && (
        <Button
          size="small"
          onClick={() => {
            onApply(values)
            message.success(`已复制 R${source.number} 的标签缩放参数。`)
          }}
        >
          从 R{source.number} 复制
        </Button>
      )}
      <span className="context">
        {source && !values ? "该来源没有归档缩放参数。" : "仅用于寿命回归，均值和标准差应来自原训练组。"}
      </span>
    </div>
  )
}
