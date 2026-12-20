import { Modal, Spin } from "antd"
import { ChevronRight, File, FileArchive, FileText, Folder } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import type { Artifact, RunDetail } from "../../../contracts/http/runs"
import { requestResponse } from "../../api/http"
import { append, visible } from "../../ui/consoleText"
import { DownloadFile } from "../../ui/DownloadFile"
import { size } from "../../ui/format"

type Node =
  | { kind: "file"; name: string; path: string; bytes: number }
  | { kind: "folder"; name: string; path: string; children: Node[]; count: number; bytes: number }

const previewLimit = 512 * 1024
const shownLimit = 200_000
const textTypes = new Set(["json", "jsonl", "log", "yaml", "yml", "txt", "md", "py", "csv", "toml", "tsv"])
const weightTypes = /\.(safetensors|onnx|pt|pth|bin)$/i
// 实验目录里最先要看的那几个文件排在最前面
const first = ["config.yaml", "train.log", "metrics.jsonl", "best_result.json", "status.json", "console.log"]

/** deeplatform 的实验目录里各个文件的用途。 */
const descriptions: [RegExp, string][] = [
  [/^config\.yaml$/, "实验的 YAML，已绑定设备、数据目录和已有权重"],
  [/^train\.log$/, "进程的终端输出"],
  [/^metrics\.jsonl$/, "每轮的训练、验证和测试指标"],
  [/^best_result\.json$/, "最佳轮次的指标和逐电池预测"],
  [/^status\.json$/, "平台写出的状态"],
  [/^console\.log$/, "日志初始化之前的进程输出"],
  [/^checkpoint\/scalers\.json$/, "标签缩放，评估和微调时随权重读取"],
  [/^checkpoint\/(label_scaler|life_class_scaler)$/, "标签缩放"],
  [/^data_split\//, "数据划分"],
  [/^Life labels\//, "寿命标签"],
  [/^seen_unseen_labels\//, "seen/unseen 标记"],
  [/^pretrain\/model\.onnx$/, "评估读取的 ONNX 模型"],
  [/^pretrain\//, "评估或微调读取的已有权重"],
  [/^components\//, "上传的组件，平台启动时注册"],
]

/** 划分等文件的名称在写入时做了百分号编码，显示时还原；解不开或含有控制字符时保留原名。 */
export function displayName(name: string) {
  try {
    const decoded = decodeURIComponent(name)
    return /[\p{Cc}\\/]/u.test(decoded) ? name : decoded
  } catch {
    return name
  }
}

const previewable = (node: Node) =>
  node.kind === "file" && node.bytes <= previewLimit && textTypes.has(node.name.split(".").at(-1)?.toLowerCase() ?? "")

const describe = (node: Node, run: Pick<RunDetail, "bestEpoch" | "epoch">) => {
  if (node.kind === "file" && node.path === "checkpoint/model.safetensors")
    return run.bestEpoch ? `权重 · 验证最佳 · 第 ${run.bestEpoch} 轮` : `权重 · 训练结束 · 第 ${run.epoch} 轮`
  return descriptions.find(([pattern]) => pattern.test(node.path))?.[1]
}

interface Branch {
  name: string
  path: string
  folders: Map<string, Branch>
  files: Artifact[]
}

/** 按路径把文件归入文件夹。每一层先列文件，再列文件夹。 */
function build(artifacts: Artifact[]): Node[] {
  const root: Branch = { name: "", path: "", folders: new Map(), files: [] }
  for (const file of artifacts) {
    const parts = file.name.split("/")
    let branch = root
    for (const part of parts.slice(0, -1)) {
      let next = branch.folders.get(part)
      if (!next) {
        next = { name: part, path: branch.path ? `${branch.path}/${part}` : part, folders: new Map(), files: [] }
        branch.folders.set(part, next)
      }
      branch = next
    }
    branch.files.push(file)
  }
  const nodes = (branch: Branch): Node[] => {
    const rank = (name: string) => {
      const index = first.indexOf(name)
      return index < 0 ? first.length : index
    }
    const files = [...branch.files]
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .map<Node>((file) => ({
        kind: "file",
        name: file.name.split("/").at(-1) ?? file.name,
        path: file.name,
        bytes: file.bytes,
      }))
    const folders = [...branch.folders.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map<Node>((folder) => {
        const children = nodes(folder)
        return {
          kind: "folder",
          name: folder.name,
          path: folder.path,
          children,
          count: children.reduce((n, child) => n + (child.kind === "file" ? 1 : child.count), 0),
          bytes: children.reduce((n, child) => n + child.bytes, 0),
        }
      })
    return [...files, ...folders]
  }
  return nodes(root)
}

/** 运行目录里的文件，按实验目录的文件夹结构排列。文本文件可以预览，每个文件都能单独下载。 */
export function ArtifactTree({ run }: { run: Pick<RunDetail, "id" | "number" | "artifacts" | "bestEpoch" | "epoch"> }) {
  const tree = useMemo(() => build(run.artifacts), [run.artifacts])
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [preview, setPreview] = useState<Node | null>(null)
  const toggle = (path: string) =>
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  if (!run.artifacts.length) return null
  return (
    <div className="artifact-tree">
      <Nodes tree={tree} run={run} depth={0} collapsed={collapsed} toggle={toggle} preview={setPreview} />
      {preview && <Preview run={run} node={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}

function Nodes({
  tree,
  run,
  depth,
  collapsed,
  toggle,
  preview,
}: {
  tree: Node[]
  run: Pick<RunDetail, "id" | "number" | "bestEpoch" | "epoch">
  depth: number
  collapsed: Set<string>
  toggle: (path: string) => void
  preview: (node: Node) => void
}) {
  return (
    <>
      {tree.map((node) => {
        const description = describe(node, run)
        const open = node.kind === "folder" && !collapsed.has(node.path)
        return (
          <div key={node.path}>
            {node.kind === "folder" ? (
              <button
                type="button"
                className="artifact-row folder"
                style={{ paddingLeft: 4 + depth * 18 }}
                aria-expanded={open}
                onClick={() => toggle(node.path)}
              >
                <ChevronRight size={14} className={`artifact-chevron${open ? " open" : ""}`} aria-hidden="true" />
                <Folder size={15} className="artifact-icon" aria-hidden="true" />
                <span className="artifact-name">{node.name}/</span>
                <span className="artifact-desc">
                  {node.count} 项 · {size(node.bytes)}
                </span>
              </button>
            ) : (
              <div className="artifact-row" style={{ paddingLeft: 4 + depth * 18 }}>
                <span className="artifact-icon">
                  {previewable(node) ? (
                    <FileText size={15} aria-hidden="true" />
                  ) : weightTypes.test(node.name) ? (
                    <FileArchive size={15} aria-hidden="true" />
                  ) : (
                    <File size={15} aria-hidden="true" />
                  )}
                </span>
                <span className="artifact-name">{displayName(node.name)}</span>
                <span className="artifact-desc">{description}</span>
                <span className="artifact-size">{size(node.bytes)}</span>
                <span className="artifact-actions">
                  {previewable(node) && (
                    <button type="button" className="link" onClick={() => preview(node)}>
                      预览
                    </button>
                  )}
                  <DownloadFile
                    path={`runs/${run.id}/artifacts/${encodeURIComponent(node.path)}`}
                    name={`R${run.number}-${node.path}`}
                  />
                </span>
              </div>
            )}
            {open && (
              <Nodes
                tree={node.children}
                run={run}
                depth={depth + 1}
                collapsed={collapsed}
                toggle={toggle}
                preview={preview}
              />
            )}
          </div>
        )
      })}
    </>
  )
}

function Preview({ run, node, onClose }: { run: Pick<RunDetail, "id">; node: Node; onClose: () => void }) {
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const [truncated, setTruncated] = useState(false)
  useEffect(() => {
    let active = true
    setText("")
    setError("")
    requestResponse(`runs/${run.id}/artifacts/${encodeURIComponent(node.path)}`)
      .then(async (response) => {
        // 与终端面板相同：回车符刷新的进度条只保留最后一次，控制字符不显示
        const body = visible(append("", await response.text(), false).text)
        if (!active) return
        setTruncated(body.length > shownLimit)
        setText(body.slice(0, shownLimit))
      })
      .catch((error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : "文件读取失败。")
      })
    return () => {
      active = false
    }
  }, [run.id, node.path])
  return (
    <Modal open title={displayName(node.path)} width={860} footer={null} onCancel={onClose}>
      {error && <p className="negative">{error}</p>}
      {!text && !error && <Spin size="small" />}
      {truncated && (
        <p className="caution">文件较大，只显示前 {shownLimit.toLocaleString("en-US")} 个字符，完整内容请下载。</p>
      )}
      {text && <pre className="artifact-preview">{text}</pre>}
    </Modal>
  )
}
