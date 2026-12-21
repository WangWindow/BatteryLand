import { Alert, Button, Modal, Spin } from "antd"
import { Download, FileUp } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import {
  type ComponentDetails,
  type Declaration,
  maxSourceBytes,
  type Registry,
  type UploadComponent as Upload,
} from "../../../contracts/http/components"
import { download } from "../../ui/download"
import { componentId, inspectSource } from "./queries"

interface Props {
  current?: ComponentDetails
  example?: ComponentDetails
  registry: Registry
  saving: boolean
  error: Error | null
  onCancel: () => void
  onSubmit: (input: Upload) => void
}

function conflict(found: Declaration[], registry: Registry, current?: ComponentDetails) {
  const previous = new Set(
    registry.filter((item) => current && item.origin === "uploaded" && item.digest === current.digest).map(componentId),
  )
  for (const item of found) {
    const key = componentId(item)
    if (previous.delete(key)) continue
    if (registry.some((entry) => componentId(entry) === key))
      return `${item.scope}/${item.type} 已登记，请更换注册名或从组件详情更新源码。`
    if (current) return "更新时请保留原文件中的注册名和注册域。新组件可单独上传。"
  }
  if (previous.size) return `源码缺少原注册项 ${[...previous].join("、")}。`
}

export function UploadComponent({ current, example, registry, saving, error, onCancel, onSubmit }: Props) {
  const [preview, setPreview] = useState<{ input: Upload; found: Declaration[] }>()
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState("")
  const controller = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => controller.current?.abort(), [])

  async function read(file: File) {
    controller.current?.abort()
    const next = new AbortController()
    controller.current = next
    setPreview(undefined)
    setProblem("")
    setReading(true)
    try {
      if (!file.name.toLowerCase().endsWith(".py") || file.size > maxSourceBytes || !file.size)
        return setProblem("请选择 256 KiB 以内的非空 .py 文件。")
      const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      const input = { source, filename: file.name, key: current?.key }
      const found = await inspectSource(input, next.signal)
      if (!next.signal.aborted) setPreview({ input, found })
    } catch (cause) {
      if (!next.signal.aborted)
        setProblem(cause instanceof Error ? cause.message : "无法读取源码，请确认文件使用 UTF-8。")
    } finally {
      if (!next.signal.aborted) setReading(false)
    }
  }

  const issue = problem || (preview && conflict(preview.found, registry, current))
  return (
    <Modal
      open
      width={620}
      title={current ? `更新 ${current.filename}` : "上传 Python 组件"}
      okText={current ? "登记新版本" : "登记组件"}
      onOk={() => preview && !issue && onSubmit(preview.input)}
      okButtonProps={{ disabled: !preview || !!issue || reading }}
      confirmLoading={saving}
      onCancel={onCancel}
      closable={!saving}
      cancelButtonProps={{ disabled: saving }}
    >
      <p>
        从 <code>@R.注册域.register</code> 识别类和工厂函数。选择一个 UTF-8 编码的 .py 文件，最大 256 KiB。
      </p>
      <div className="component-row">
        <input
          hidden
          ref={picker}
          aria-label="组件源码"
          type="file"
          accept=".py"
          disabled={saving}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ""
            if (file) void read(file)
          }}
        />
        <Button icon={<FileUp size={14} />} disabled={saving} onClick={() => picker.current?.click()}>
          {preview ? "重新选择" : "选择源码"}
        </Button>
        {reading ? (
          <Spin size="small" />
        ) : preview ? (
          <code>{preview.input.filename}</code>
        ) : (
          example && (
            <Button
              type="link"
              icon={<Download size={14} />}
              onClick={() => download(example.filename, example.source, "text/x-python")}
            >
              下载 {example.type} 参考源码
            </Button>
          )
        )}
      </div>
      {preview && (
        <div className="component-preview">
          {preview.found.map((item) => (
            <div key={componentId(item)}>
              <strong>
                {item.scope} / {item.type}
              </strong>
              <code>
                {item.symbol}(
                {[
                  ...item.parameters.map(
                    (p) => `${p.name}${p.annotation ? `: ${p.annotation}` : ""}${p.required ? "" : ` = ${p.default}`}`,
                  ),
                  ...(item.inherited ? ["继承构造参数"] : item.acceptsExtraParams ? ["**kwargs"] : []),
                ].join(", ")}
                )
              </code>
              {item.methods?.map((method) => (
                <code key={method}>{method}</code>
              ))}
            </div>
          ))}
        </div>
      )}
      {current && current.members.length > 1 && <p>本次更新会同时切换同一文件中的 {current.members.join("、")}。</p>}
      <p className="context">登记时只解析声明。运行或导出时，源码将以服务器账户的权限执行。请只使用可信代码。</p>
      {(issue || error) && <Alert type="error" title={issue || error?.message} />}
    </Modal>
  )
}
