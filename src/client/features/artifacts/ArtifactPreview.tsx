import { useQuery } from "@tanstack/react-query"
import { Alert, Empty, Modal, Segmented, Spin } from "antd"
import { LockKeyhole } from "lucide-react"
import { useState } from "react"
import { requestResponse } from "../../api/http"
import { AsyncView } from "../../ui/AsyncView"
import { visible } from "../../ui/consoleText"
import { DownloadFile } from "../../ui/DownloadFile"
import { feature } from "../../ui/feature"
import { size } from "../../ui/format"
import { JsonTree } from "./JsonTree"
import { NetronPreview } from "./NetronPreview"
import "./preview.css"

const ReadOnlyText = feature(() => import("../../editor/ReadOnlyText"))
const json = /\.(json|jsonl|ndjson)$/i

export function artifactType(name: string) {
  if (json.test(name) || /\.(log|yaml|yml|txt|md|py|csv|toml|tsv|ini|cfg|xml|js|ts|sql|sh|c|cpp|h)$/i.test(name))
    return "text"
  if (/\.(safetensors|onnx|pt|pth|ptl|npz|npy|tflite|gguf|keras|h5|pb)$/i.test(name)) return "model"
  return "binary"
}

interface Props {
  path: string
  name: string
  title: string
  download: string
  bytes: number
  dark: boolean
  onClose: () => void
}

async function readText(path: string, name: string, signal: AbortSignal) {
  const response = await requestResponse(`${path}?preview=1`, { signal })
  const truncated = response.headers.get("X-Preview-Truncated") === "1"
  const bytes = await response.arrayBuffer()
  let text: string
  try {
    // A bounded preview can end in the middle of a multibyte character.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated })
    if (text.includes("\u0000")) throw new Error()
  } catch {
    throw new Error("无法按 UTF-8 文本读取该文件，请下载查看。")
  }
  if (/\.log$/i.test(name)) {
    // Progress bars overwrite the same line. Keep the last update without console escape sequences.
    text = visible(
      text
        .replaceAll("\r\n", "\n")
        .split("\n")
        .map((line) => line.slice(line.lastIndexOf("\r") + 1))
        .join("\n"),
    )
  }
  return { text, truncated, length: bytes.byteLength }
}

export function ArtifactPreview({ name, title, bytes, path, download, dark, onClose }: Props) {
  const kind = artifactType(name)
  // Keep both views after the first toggle, including the cursor and expanded nodes.
  const [view, setView] = useState<"源码" | "结构化">()
  const structured = view === "结构化"
  const source = useQuery({
    queryKey: ["artifact", path],
    queryFn: ({ signal }) => readText(path, name, signal),
    enabled: kind === "text" && bytes > 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const data = source.data
  return (
    <Modal
      open
      centered
      className="artifact-preview"
      title={<span className="artifact-title">{title}</span>}
      width="min(1160px, 96vw)"
      footer={null}
      onCancel={onClose}
    >
      <header className="artifact-toolbar">
        <span>
          <LockKeyhole size={14} /> 只读 · {size(bytes)}
        </span>
        <div className="spacer" />
        {json.test(name) && data && (
          <Segmented
            aria-label="显示方式"
            options={["源码", { label: "结构化", value: "结构化", disabled: data.truncated }]}
            value={view ?? "源码"}
            onChange={(value) => setView(value === "结构化" ? "结构化" : "源码")}
          />
        )}
        <DownloadFile path={path} name={download} />
      </header>
      {!bytes ? (
        <Empty description="文件为空" />
      ) : kind === "model" ? (
        <NetronPreview dark={dark} name={name} path={path} onClose={onClose} />
      ) : kind === "binary" ? (
        <Empty description="暂不支持预览此格式，请下载查看。" />
      ) : source.isError ? (
        <Alert type="error" showIcon title={source.error.message} />
      ) : !data ? (
        <Spin />
      ) : (
        <>
          {data.truncated && <p className="caution">文件较大，仅显示前 {size(data.length)}。请下载查看完整内容。</p>}
          <div className="artifact-view">
            <div className="artifact-source" inert={structured}>
              <AsyncView label="文本预览">
                <ReadOnlyText text={data.text} name={name} dark={dark} />
              </AsyncView>
            </div>
            {view && <JsonTree hidden={!structured} text={data.text} lines={!/\.json$/i.test(name)} />}
          </div>
        </>
      )}
    </Modal>
  )
}
