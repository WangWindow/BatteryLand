import { useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, Input, Modal, Progress, Upload } from "antd"
import { FileUp, Upload as UploadIcon, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import {
  type ImportPlan,
  type ImportResult,
  type ImportRole,
  importIssue,
  importRole,
} from "../../../contracts/http/modelImports"
import { uploadChunkBytes } from "../../../contracts/http/uploads"
import { request } from "../../api/http"
import { size } from "../../ui/format"
import { openSettings } from "../../workbench/settingsLocation"
import { modelsQuery, refreshWeights, weightKey } from "./queries"

type Selected = { role: ImportRole; file: File }
const labels: Record<ImportRole, string> = {
  weights: "训练权重",
  config: "配置",
  scalers: "缩放参数",
  graph: "ONNX",
  manifest: "模型清单",
  archive: "ZIP 归档",
}

async function upload(files: Selected[], plan: ImportPlan, signal: AbortSignal, onProgress: (n: number) => void) {
  const { id } = await request<{ id: string }>("model-imports", { method: "POST", body: JSON.stringify(plan), signal })
  const prefix = `model-imports/${id}`
  try {
    const total = files.reduce((sum, f) => sum + f.file.size, 0)
    let sent = 0
    for (const [index, { file }] of files.entries()) {
      for (let offset = 0; offset < file.size; offset += uploadChunkBytes) {
        const body = file.slice(offset, offset + uploadChunkBytes)
        await request(`${prefix}/${index}?offset=${offset}`, { method: "PUT", body, signal })
        sent += body.size
        onProgress(Math.floor((100 * sent) / total))
      }
    }
    return await request<ImportResult>(`${prefix}/verify`, { method: "POST", signal })
  } catch (error) {
    await request(prefix, { method: "DELETE" }).catch(() => {})
    throw error
  }
}

function ImportDialog({ close, onSelect }: { close: () => void; onSelect: (id: string) => void }) {
  const client = useQueryClient()
  const { message } = App.useApp()
  const [files, setFiles] = useState<Selected[]>([])
  const [name, setName] = useState("")
  const [trusted, setTrusted] = useState(false)
  const [viq, setViq] = useState(false)
  const [error, setError] = useState("")
  const [progress, setProgress] = useState<number>()
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const busy = progress !== undefined
  const raw = files.length === 1 && files[0]?.role === "graph"
  const plan: ImportPlan = {
    files: files.map(({ file, role }) => ({ role, bytes: file.size })),
    name: name.trim() || undefined,
    trusted: true,
    viq: raw && viq,
  }
  const issue = files.length ? importIssue(plan) : undefined
  const replace = (next: Selected[]) => {
    setFiles(next)
    setError("")
    setTrusted(false)
    setViq(false)
  }
  function add(selected: File[]) {
    const next = files.slice()
    for (const file of selected) {
      const role = importRole(file.name)
      if (!role) return setError(`无法识别文件 ${file.name}。`)
      if (next.some((item) => item.role === role)) return setError(`${labels[role]}只需选择一份，请先移除原文件。`)
      next.push({ role, file })
    }
    replace(next)
  }
  async function submit() {
    if (!trusted || issue || !files.length || stop.current) return
    const controller = new AbortController()
    stop.current = controller
    setProgress(0)
    setError("")
    try {
      const result = await upload(files, plan, controller.signal, setProgress)
      await Promise.all([refreshWeights(client), client.invalidateQueries({ queryKey: modelsQuery.queryKey })])
      if (controller.signal.aborted) return
      onSelect(result.kind === "weights" ? weightKey(result.id) : result.id)
      message.success(`${result.reused ? "已定位到已有模型" : "已导入"}「${result.name}」`)
      close()
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "导入失败，请重新选择文件。")
    } finally {
      stop.current = null
      setProgress(undefined)
    }
  }
  return (
    <Modal
      open
      title="导入模型"
      width={560}
      onCancel={() => {
        stop.current?.abort()
        close()
      }}
      onOk={() => void submit()}
      okText="导入"
      cancelText={busy ? "停止导入" : "取消"}
      okButtonProps={{ disabled: !trusted || !files.length || !!issue, loading: busy }}
    >
      <div className="model-import">
        <Upload.Dragger
          multiple
          disabled={busy}
          showUploadList={false}
          accept=".safetensors,.yaml,.yml,.onnx,.zip,.json"
          beforeUpload={(file, list) => {
            if (file === list[0]) add(list)
            return Upload.LIST_IGNORE
          }}
        >
          <FileUp size={22} />
          <div>点击选择或拖入文件，可分次添加</div>
        </Upload.Dragger>
        {!files.length && (
          <dl className="model-import-formats">
            <dt>训练权重</dt>
            <dd>.safetensors、config.yaml 和 scalers.json</dd>
            <dt>ONNX</dt>
            <dd>.onnx，可附带 manifest.json</dd>
            <dt>ZIP</dt>
            <dd>BatteryLand 实验归档或 ONNX 推理包</dd>
          </dl>
        )}
        {files.map((item) => (
          <div className="model-import-file" key={item.role}>
            <span className="context">{labels[item.role]}</span>
            <span className="model-import-name" title={item.file.name}>
              {item.file.name}
            </span>
            <span className="context">{size(item.file.size)}</span>
            <Button
              size="small"
              type="text"
              icon={<X size={14} />}
              aria-label={`移除 ${item.file.name}`}
              disabled={busy}
              onClick={() => replace(files.filter((f) => f !== item))}
            />
          </div>
        ))}
        {issue && <span className="context">{issue}</span>}
        {raw && (
          <>
            <Checkbox checked={viq} disabled={busy} onChange={(event) => setViq(event.target.checked)}>
              使用 BatteryLife 的 V/I/Q 预处理，输出为 EOL 圈数
            </Checkbox>
            {!viq && <span className="context">仅解析和预览。要评估电芯，请补充 manifest.json 或确认上述约定。</span>}
          </>
        )}
        <Input
          aria-label="模型名称"
          placeholder="模型名称（可选）"
          value={name}
          maxLength={80}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        <Checkbox checked={trusted} disabled={busy} onChange={(event) => setTrusted(event.target.checked)}>
          我确认文件来源可信，使用训练环境检查模型
        </Checkbox>
        {busy && (
          <div aria-live="polite">
            {progress === 100 ? "正在校验模型和输入配置…" : "正在上传…"}
            <Progress percent={progress} status="active" />
          </div>
        )}
        {error && (
          <Alert
            type="error"
            showIcon
            title={error}
            action={
              error.includes("环境") ? (
                <Button
                  size="small"
                  onClick={() => {
                    close()
                    openSettings("training")
                  }}
                >
                  配置环境
                </Button>
              ) : undefined
            }
          />
        )}
      </div>
    </Modal>
  )
}

export function ImportModel({ onSelect }: { onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="primary" icon={<UploadIcon size={15} />} onClick={() => setOpen(true)}>
        导入模型
      </Button>
      {open && <ImportDialog onSelect={onSelect} close={() => setOpen(false)} />}
    </>
  )
}
