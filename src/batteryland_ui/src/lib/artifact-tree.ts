import type { Artifact } from "../api/types"

export type ArtifactTreeNode =
  | { type: "file"; artifact: Artifact }
  | {
      type: "folder"
      name: string
      path: string
      children: ArtifactTreeNode[]
      fileCount: number
      totalSize: number
    }

export type ArtifactRunGroup = {
  key: string
  runId: string | null
  label: string
  startedAt: string | null
  nodes: ArtifactTreeNode[]
  fileCount: number
  totalSize: number
  hasWeights: boolean
}

type MutableFolder = {
  name: string
  path: string
  folders: Map<string, MutableFolder>
  files: Artifact[]
}

const textExtensions = new Set([
  ".csv",
  ".ini",
  ".json",
  ".jsonl",
  ".log",
  ".md",
  ".py",
  ".sh",
  ".toml",
  ".tsv",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
])

const kindLabels: Record<string, string> = {
  checkpoint: "权重",
  config: "配置",
  directory: "目录",
  file: "文件",
  input_manifest: "输入清单",
  log: "日志",
  metrics: "指标",
  result: "结果",
  status: "状态",
}

export function isTextPreviewable(name: string): boolean {
  const suffix = `.${name.split(".").at(-1)?.toLowerCase() ?? ""}`
  return textExtensions.has(suffix)
}

export function previewLanguage(name: string): "json" | "python" | "text" | "yaml" {
  const suffix = name.split(".").at(-1)?.toLowerCase()
  if (suffix === "yaml" || suffix === "yml") return "yaml"
  if (suffix === "json" || suffix === "jsonl") return "json"
  if (suffix === "py") return "python"
  return "text"
}

export function artifactKindLabel(kind: string): string {
  return kindLabels[kind] ?? kind
}

/** Parse the start time embedded in `<experiment>_YYYYmmdd_HHMMSS_<microseconds>_<pid>`. */
export function runFolderTime(runId: string): Date | null {
  const match = /_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_\d+_\d+$/.exec(runId)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const value = new Date(year, month - 1, day, hour, minute, second)
  if (
    value.getFullYear() !== year ||
    value.getMonth() !== month - 1 ||
    value.getDate() !== day ||
    value.getHours() !== hour ||
    value.getMinutes() !== minute ||
    value.getSeconds() !== second
  ) {
    return null
  }
  return value
}

export function formatRunTime(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0")
  return `${value.getFullYear()}年${value.getMonth() + 1}月${value.getDate()}日 ${pad(value.getHours())}:${pad(
    value.getMinutes(),
  )}`
}

function createdTime(artifacts: Artifact[]): Date | null {
  const times = artifacts
    .map((artifact) => new Date(artifact.created_at).getTime())
    .filter((value) => Number.isFinite(value))
  if (!times.length) return null
  return new Date(Math.min(...times))
}

function folderPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name
}

function insertFile(root: MutableFolder, segments: string[], artifact: Artifact): void {
  let folder = root
  for (const name of segments.slice(0, -1)) {
    const path = folderPath(folder.path, name)
    let next = folder.folders.get(name)
    if (!next) {
      next = { name, path, folders: new Map(), files: [] }
      folder.folders.set(name, next)
    }
    folder = next
  }
  folder.files.push(artifact)
}

function countSize(nodes: ArtifactTreeNode[]): { fileCount: number; totalSize: number } {
  let fileCount = 0
  let totalSize = 0
  for (const node of nodes) {
    if (node.type === "file") {
      fileCount += 1
      totalSize += node.artifact.size ?? 0
    } else {
      fileCount += node.fileCount
      totalSize += node.totalSize
    }
  }
  return { fileCount, totalSize }
}

function finalizeFolder(folder: MutableFolder): ArtifactTreeNode[] {
  const folders = [...folder.folders.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map<ArtifactTreeNode>((child) => {
      const children = finalizeFolder(child)
      const totals = countSize(children)
      return {
        type: "folder",
        name: child.name,
        path: child.path,
        children,
        fileCount: totals.fileCount,
        totalSize: totals.totalSize,
      }
    })
  const files = [...folder.files]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map<ArtifactTreeNode>((artifact) => ({ type: "file", artifact }))
  return [...folders, ...files]
}

function buildNodes(artifacts: Artifact[], runId: string | null): ArtifactTreeNode[] {
  const root: MutableFolder = { name: "", path: "", folders: new Map(), files: [] }
  for (const artifact of artifacts) {
    const fullPath = artifact.path?.split("/").filter(Boolean) ?? []
    const relative = runId && fullPath.length >= 2 ? fullPath.slice(2) : fullPath
    insertFile(root, relative.length ? relative : [artifact.name], artifact)
  }
  return finalizeFolder(root)
}

/**
 * Group artifacts by their run folder so config, metrics, results and checkpoints
 * stay visibly connected. Artifacts without a run path collect under `其他产物`.
 */
export function groupArtifacts(artifacts: Artifact[]): ArtifactRunGroup[] {
  const groups = new Map<string, { runId: string | null; artifacts: Artifact[] }>()
  for (const artifact of artifacts) {
    const segments = artifact.path?.split("/").filter(Boolean) ?? []
    const runId = segments[0] === "runs" && segments[1] ? segments[1] : null
    const key = runId ?? "other"
    const group = groups.get(key) ?? { runId, artifacts: [] }
    group.artifacts.push(artifact)
    groups.set(key, group)
  }
  const result = [...groups.entries()].map<ArtifactRunGroup>(([key, group]) => {
    const started = group.runId ? runFolderTime(group.runId) : null
    const fallback = started ?? createdTime(group.artifacts)
    const nodes = buildNodes(group.artifacts, group.runId)
    const totals = countSize(nodes)
    return {
      key,
      runId: group.runId,
      label: group.runId ? (fallback ? formatRunTime(fallback) : "开始时间未知") : "其他产物",
      startedAt: started?.toISOString() ?? null,
      nodes,
      fileCount: totals.fileCount,
      totalSize: totals.totalSize,
      hasWeights: group.artifacts.some(
        (artifact) => artifact.kind === "checkpoint" && /\.(safetensors|pth|pt|bin)$/i.test(artifact.name),
      ),
    }
  })
  return result.sort((left, right) => {
    if (!left.runId) return 1
    if (!right.runId) return -1
    return (right.startedAt ?? "").localeCompare(left.startedAt ?? "")
  })
}
