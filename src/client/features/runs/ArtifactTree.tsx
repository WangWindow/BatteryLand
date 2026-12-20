import { ChevronRight, File, FileArchive, FileText, Folder } from "lucide-react"
import { useMemo, useState } from "react"
import type { Artifact, RunDetail } from "../../../contracts/http/runs"
import { DownloadFile } from "../../ui/DownloadFile"
import { downloadPrefix, size } from "../../ui/format"
import { ArtifactPreview, artifactType } from "../artifacts/ArtifactPreview"

type Node =
  | { kind: "file"; name: string; path: string; bytes: number }
  | { kind: "folder"; name: string; path: string; children: Node[]; count: number; bytes: number }

type FileNode = Extract<Node, { kind: "file" }>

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
  [/^Life labels\//, "EOL"],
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

const describe = (node: Node, run: Pick<RunDetail, "bestEpoch" | "epoch">) => {
  if (node.kind === "file" && node.path === "checkpoint/model.safetensors")
    return run.bestEpoch ? `权重 · 第 ${run.bestEpoch} 轮` : "模型权重"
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

/** 运行目录里的文件，按实验目录的文件夹结构排列。点击文件预览，下载有单独的入口。 */
export function ArtifactTree({
  run,
  dark,
}: {
  dark: boolean
  run: Pick<RunDetail, "id" | "name" | "createdAt" | "artifacts" | "bestEpoch" | "epoch">
}) {
  const tree = useMemo(() => build(run.artifacts), [run.artifacts])
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [preview, setPreview] = useState<FileNode | null>(null)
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
      <Nodes tree={tree} run={run} collapsed={collapsed} toggle={toggle} preview={setPreview} />
      {preview && (
        <ArtifactPreview
          path={artifactPath(run.id, preview.path)}
          name={displayName(preview.name)}
          title={preview.path.split("/").map(displayName).join("/")}
          download={`${downloadPrefix(run)}-${preview.path.replaceAll("/", "-")}`}
          bytes={preview.bytes}
          dark={dark}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  )
}

const artifactPath = (id: string, path: string) => `runs/${id}/artifacts/${encodeURIComponent(path)}`

function Nodes({
  tree,
  run,
  collapsed,
  toggle,
  preview,
}: {
  tree: Node[]
  run: Pick<RunDetail, "id" | "name" | "createdAt" | "bestEpoch" | "epoch">
  collapsed: Set<string>
  toggle: (path: string) => void
  preview: (node: FileNode) => void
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
              <div className="artifact-file">
                <button
                  type="button"
                  className="artifact-row"
                  aria-label={`预览 ${displayName(node.name)}`}
                  onClick={() => preview(node)}
                >
                  <span className="artifact-icon">
                    {artifactType(node.name) === "text" ? (
                      <FileText size={15} />
                    ) : artifactType(node.name) === "model" ? (
                      <FileArchive size={15} />
                    ) : (
                      <File size={15} />
                    )}
                  </span>
                  <span className="artifact-name">{displayName(node.name)}</span>
                  <span className="artifact-desc">{description}</span>
                  <span className="artifact-size">{size(node.bytes)}</span>
                </button>
                <DownloadFile
                  path={artifactPath(run.id, node.path)}
                  name={`${downloadPrefix(run)}-${node.path.replaceAll("/", "-")}`}
                />
              </div>
            )}
            {open && (
              <div className="tree-branch">
                <Nodes tree={node.children} run={run} collapsed={collapsed} toggle={toggle} preview={preview} />
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}
