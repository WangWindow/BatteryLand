import {
  ChevronRight,
  Download,
  File,
  FileArchive,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
} from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Artifact } from "../api/types"
import type { BundleDownloadAction } from "../features/bundles/runtime"
import {
  type ArtifactRunGroup,
  type ArtifactTreeNode,
  artifactKindLabel,
  isTextPreviewable,
} from "../lib/artifact-tree"
import { bytes } from "../lib/format"
import { cn } from "../lib/utils"

export function ExperimentArtifactTree({
  runs,
  onPreview,
  onDownload,
  downloadingId,
  onExport,
  exportActions,
  onExportAction,
  exportEnabled = false,
  exportPending = false,
}: {
  runs: ArtifactRunGroup[]
  onPreview: (artifact: Artifact) => void
  onDownload: (artifact: Artifact) => void
  downloadingId?: string
  onExport?: (precision: "fp32" | "fp16" | "int8") => void
  exportActions?: BundleDownloadAction[]
  onExportAction?: (action: BundleDownloadAction) => void
  exportEnabled?: boolean
  exportPending?: boolean
}) {
  const actions = exportActions ?? []
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const defaultOpen = runs.filter((run, index) => run.runId === null || index === 0).map((run) => run.key)
    return new Set(defaultOpen)
  })
  const totalFiles = runs.reduce((total, run) => total + run.fileCount, 0)
  const runCount = runs.filter((run) => run.runId !== null).length

  function toggle(key: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <section className="overflow-hidden rounded-lg border border-border">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <h2 className="text-base font-semibold">运行产物</h2>
        <span className="text-xs text-muted-foreground">
          {runCount ? `${runCount} 次运行 · ${totalFiles} 个文件` : `${totalFiles} 个文件`}
        </span>
      </header>
      <div className="divide-y divide-border">
        {runs.map((run) => {
          const open = expanded.has(run.key)
          return (
            <div key={run.key}>
              <div className="flex items-center gap-0.5 py-0.5 pr-1 pl-1">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(run.key)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <ChevronRight
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform",
                      open && "rotate-90",
                    )}
                    aria-hidden="true"
                  />
                  {open ? (
                    <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {run.runId ? `运行 ${run.label}` : run.label}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {run.fileCount} 个文件 · {bytes(run.totalSize)}
                      {run.hasWeights ? " · 含模型权重" : ""}
                    </span>
                  </span>
                </button>
                {run.hasWeights && exportEnabled && (actions.length ? onExportAction : onExport) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`导出 ${run.label} 的模型`}
                        title="导出模型"
                        disabled={exportPending}
                      >
                        {exportPending ? (
                          <Loader2 className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Download aria-hidden="true" />
                        )}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={actions.length ? "w-52" : "w-40"}>
                      {actions.length ? (
                        actions.map((action) => (
                          <DropdownMenuItem
                            key={`${action.bundleId}:${action.action}`}
                            disabled={exportPending}
                            onSelect={() => onExportAction?.(action)}
                          >
                            {action.label}
                          </DropdownMenuItem>
                        ))
                      ) : (
                        <>
                          <DropdownMenuItem disabled={exportPending} onSelect={() => onExport?.("fp32")}>
                            ONNX · FP32
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={exportPending} onSelect={() => onExport?.("fp16")}>
                            ONNX · FP16
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={exportPending} onSelect={() => onExport?.("int8")}>
                            ONNX · INT8
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              {open && (
                <div className="pb-1.5">
                  <ArtifactNodes
                    nodes={run.nodes}
                    onPreview={onPreview}
                    onDownload={onDownload}
                    downloadingId={downloadingId}
                    expanded={expanded}
                    onToggle={toggle}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function ArtifactNodes({
  nodes,
  onPreview,
  onDownload,
  downloadingId,
  expanded,
  onToggle,
}: {
  nodes: ArtifactTreeNode[]
  onPreview: (artifact: Artifact) => void
  onDownload: (artifact: Artifact) => void
  downloadingId?: string
  expanded: Set<string>
  onToggle: (key: string) => void
}) {
  return (
    <>
      {nodes.map((node) =>
        node.type === "file" ? (
          <ArtifactFileRow
            key={`${node.artifact.id}`}
            artifact={node.artifact}
            onPreview={onPreview}
            onDownload={onDownload}
            downloading={downloadingId === node.artifact.id}
          />
        ) : (
          <div key={node.path}>
            <div className="flex items-center gap-0.5 pr-1 pl-3">
              <button
                type="button"
                aria-expanded={expanded.has(node.path)}
                onClick={() => onToggle(node.path)}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    expanded.has(node.path) && "rotate-90",
                  )}
                  aria-hidden="true"
                />
                <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{node.name}/</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {node.fileCount} 项 · {bytes(node.totalSize)}
                </span>
              </button>
            </div>
            {expanded.has(node.path) && (
              <div className="pl-3">
                <ArtifactNodes
                  nodes={node.children}
                  onPreview={onPreview}
                  onDownload={onDownload}
                  downloadingId={downloadingId}
                  expanded={expanded}
                  onToggle={onToggle}
                />
              </div>
            )}
          </div>
        ),
      )}
    </>
  )
}

function ArtifactFileRow({
  artifact,
  onPreview,
  onDownload,
  downloading,
}: {
  artifact: Artifact
  onPreview: (artifact: Artifact) => void
  onDownload: (artifact: Artifact) => void
  downloading: boolean
}) {
  const previewable =
    artifact.availability === "available" && !artifact.is_directory && isTextPreviewable(artifact.name)
  const downloadable = artifact.availability === "available" && !artifact.is_directory
  const Icon = previewable ? FileText : artifact.kind === "checkpoint" ? FileArchive : File
  const meta = `${artifactKindLabel(artifact.kind)} · ${bytes(artifact.size)}${
    artifact.availability === "available" ? "" : " · 不可用"
  }`
  const label = (
    <>
      <span className="block truncate font-mono text-[12px]">{artifact.name}</span>
      <span className="block truncate text-xs text-muted-foreground">{meta}</span>
    </>
  )
  return (
    <div className="flex items-center gap-0.5 pr-1 pl-3 hover:bg-muted/40">
      <Icon className="ml-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {previewable ? (
        <button
          type="button"
          aria-label={`预览 ${artifact.name}`}
          title={`预览 ${artifact.name}`}
          onClick={() => onPreview(artifact)}
          className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          {label}
        </button>
      ) : (
        <div className="min-w-0 flex-1 px-1.5 py-1">{label}</div>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`下载 ${artifact.name}`}
        title={downloadable ? undefined : "目录或缺失的产物不能下载"}
        disabled={!downloadable || downloading}
        onClick={() => onDownload(artifact)}
      >
        {downloading ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Download aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}
