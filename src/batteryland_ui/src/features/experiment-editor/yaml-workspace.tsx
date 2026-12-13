import { FileCode2, Loader2, Search, Upload } from "lucide-react"
import { useCallback, useMemo, useRef, useState } from "react"
import { ErrorNotice } from "../../components/common"
import { Badge } from "../../components/ui/badge"
import { Button } from "../../components/ui/button"
import { cn } from "../../lib/utils"
import type { CandidateControls, CursorCandidates } from "./candidates"
import { CandidatesPanel } from "./candidates-panel"
import type { CompletionCatalog } from "./completion"
import type { AdapterCodeAction, AdapterCompletionItem } from "./editor-adapters"
import type { EditorController } from "./use-experiment-editor"
import { lineStartForNumber, topLevelTargets } from "./yaml-context"
import { YamlPane } from "./yaml-pane"

function SkeletonRows() {
  return (
    <div
      className="flex min-h-[490px] flex-col gap-2.5 border-t border-border bg-background px-4 py-4"
      role="status"
    >
      <span className="mb-1 text-xs text-muted-foreground">正在读取训练配置…</span>
      {[
        { id: "line-1", width: 38 },
        { id: "line-2", width: 22 },
        { id: "line-3", width: 18 },
        { id: "line-4", width: 26 },
        { id: "line-5", width: 18 },
        { id: "line-6", width: 30 },
        { id: "line-7", width: 18 },
        { id: "line-8", width: 22 },
      ].map((row, index) => (
        <div key={row.id} className="flex items-center gap-3">
          <span className="w-7 shrink-0 text-right font-mono text-[11px] text-muted-foreground/60">
            {index + 1}
          </span>
          <span
            className="h-3.5 animate-pulse rounded-sm bg-muted"
            style={{ width: `${row.width}%` }}
            aria-hidden="true"
          />
        </div>
      ))}
    </div>
  )
}

function LoadRetry({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <div
      className="flex min-h-[120px] items-center gap-2 border-t border-border px-4 py-4 text-sm text-muted-foreground"
      role="status"
    >
      <span>{label}</span>
      <span aria-hidden="true">·</span>
      <Button variant="link" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  )
}

export function YamlWorkspace({ editor }: { editor: EditorController }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [jumpOpen, setJumpOpen] = useState(false)
  const [lineJumpOpen, setLineJumpOpen] = useState(false)
  const [lineNumber, setLineNumber] = useState("")
  const [candidates, setCandidates] = useState<CursorCandidates | null>(null)
  const controlsRef = useRef<CandidateControls | null>(null)
  const jumpTargets = useMemo(() => topLevelTargets(editor.configText), [editor.configText])
  const catalog = useMemo<CompletionCatalog>(
    () => ({
      schema: editor.schema,
      tasks: editor.tasks,
      components: editor.components,
      componentSchemas: editor.componentSchemas,
      splits: editor.splits,
      checkpoints: editor.checkpoints,
      devices: editor.devices,
    }),
    [
      editor.schema,
      editor.tasks,
      editor.components,
      editor.componentSchemas,
      editor.splits,
      editor.checkpoints,
      editor.devices,
    ],
  )
  const hoverCatalog = useMemo(
    () => ({
      schema: editor.schema,
      tasks: editor.tasks,
      componentSchemas: editor.componentSchemas,
      validation: editor.validation,
      federatedPreview: editor.federatedPreview,
    }),
    [editor.schema, editor.tasks, editor.componentSchemas, editor.validation, editor.federatedPreview],
  )

  const editingPending = Boolean(editor.editId && editor.queries.existingQuery.isPending)
  const templatePending = Boolean(editor.templateId && editor.queries.templateQuery.isPending)
  const templateError = Boolean(editor.templateId && editor.queries.templateQuery.isError)
  const showSkeleton =
    !editor.documentReady && (editor.declarationsPending || editingPending || templatePending)
  const showRetry = !editor.documentReady && (templateError || Boolean(editor.declarationsError))

  const handleControlsReady = useCallback((controls: CandidateControls | null) => {
    controlsRef.current = controls
  }, [])
  const acceptCandidate = useCallback((item: AdapterCompletionItem) => {
    controlsRef.current?.accept(item)
  }, [])
  const applyCandidateFix = useCallback((action: AdapterCodeAction) => {
    controlsRef.current?.applyFix(action)
  }, [])

  function jumpToLine() {
    const parsed = Number.parseInt(lineNumber, 10)
    if (Number.isFinite(parsed)) editor.jumpToPosition(lineStartForNumber(editor.configText, parsed))
    setLineJumpOpen(false)
    setLineNumber("")
  }

  return (
    <section
      className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      aria-label="YAML 实验配置"
    >
      <input
        ref={fileRef}
        className="sr-only"
        type="file"
        accept=".yaml,.yml"
        aria-label="导入 YAML 配置"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void editor.chooseImport(file)
          event.target.value = ""
        }}
      />
      <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/30 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <FileCode2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm font-semibold">YAML</span>
          <span className="h-4 border-l border-border" aria-hidden="true" />
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {editor.dirty
              ? "未保存修改"
              : editor.editId
                ? "已保存"
                : !editor.envelope.taskType
                  ? "schema · 待选择任务"
                  : "新建配置"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={jumpOpen}
            onClick={() => setJumpOpen((open) => !open)}
          >
            <Search aria-hidden="true" />
            跳转到…
          </Button>
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            <Upload aria-hidden="true" />
            导入 YAML
          </Button>
        </div>
      </div>

      {editor.importPreview && (
        <div
          className="flex flex-col gap-2 border-b border-border bg-info-muted/40 px-4 py-3 text-sm"
          role="alert"
        >
          <div className="font-medium">导入 {editor.importPreview.fileName}？</div>
          <p className="text-xs text-muted-foreground">
            将整份替换当前 YAML，不做合并或重写。名称：
            {editor.importPreview.name || "未填写"} · 数据划分：{editor.importPreview.split} · 任务：
            {editor.importPreview.taskType || "未填写"}
            {editor.importPreview.checkpoint ? ` · 源模型：${editor.importPreview.checkpoint}` : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={editor.applyImport}>
              替换 YAML
            </Button>
            <Button variant="outline" size="sm" onClick={() => editor.setImportPreview(null)}>
              取消
            </Button>
          </div>
        </div>
      )}
      <ErrorNotice error={editor.importError} />
      {editor.declarationsError && editor.documentReady && (
        <LoadRetry label="训练声明暂不可用" onRetry={editor.retryDeclarations} />
      )}

      <div className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="relative min-w-0">
          {editor.documentReady ? (
            <YamlPane
              value={editor.configText}
              onChange={editor.updateConfig}
              readOnly={editor.readOnly}
              diagnostics={editor.diagnostics}
              catalog={catalog}
              hoverCatalog={hoverCatalog}
              initialFocusPath={editor.initialFocusPath}
              initialComplete={editor.initialComplete}
              ariaLabel="YAML 配置编辑器"
              reveal={editor.reveal}
              pendingEdit={editor.pendingEdit}
              onEditApplied={editor.onEditApplied}
              onContextChange={editor.onContextChange}
              onCandidatesChange={setCandidates}
              onControlsReady={handleControlsReady}
              onAction={editor.onAction}
              onAssetNeeded={editor.requestAsset}
              onJumpRequest={() => setJumpOpen(true)}
              onLineJumpRequest={() => setLineJumpOpen(true)}
            />
          ) : showSkeleton ? (
            <SkeletonRows />
          ) : showRetry ? (
            templateError ? (
              <LoadRetry label="模板实验暂不可用" onRetry={editor.retryTemplate} />
            ) : (
              <LoadRetry label="训练声明暂不可用" onRetry={editor.retryDeclarations} />
            )
          ) : (
            <SkeletonRows />
          )}

          {jumpOpen && (
            <div
              className="absolute top-2 right-2 z-30 w-64 rounded-lg border border-border bg-popover p-1.5 shadow-lg"
              role="menu"
              aria-label="跳转到配置项"
              onKeyDown={(event) => {
                if (event.key === "Escape") setJumpOpen(false)
              }}
            >
              <div className="px-2 py-1 text-[11px] text-muted-foreground">跳转到配置项</div>
              {jumpTargets.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">YAML 暂不可解析。</p>
              ) : (
                jumpTargets.map((target) => (
                  <button
                    key={`${target.key}:${target.position}`}
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left font-mono text-xs hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    onClick={() => {
                      editor.jumpToPosition(target.position)
                      setJumpOpen(false)
                    }}
                  >
                    <span>{target.key}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {lineJumpOpen && (
            <form
              className="absolute top-2 right-2 z-30 flex items-center gap-2 rounded-lg border border-border bg-popover p-2 shadow-lg"
              aria-label="跳转到行号"
              onSubmit={(event) => {
                event.preventDefault()
                jumpToLine()
              }}
            >
              <input
                ref={(node) => node?.focus()}
                className="h-7 w-24 rounded border border-input bg-background px-2 font-mono text-xs"
                aria-label="行号"
                value={lineNumber}
                onChange={(event) => setLineNumber(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setLineJumpOpen(false)
                    setLineNumber("")
                  }
                }}
              />
              <Button size="sm" type="submit">
                跳转
              </Button>
            </form>
          )}
        </div>

        {editor.documentReady && (
          <CandidatesPanel candidates={candidates} onAccept={acceptCandidate} onFix={applyCandidateFix} />
        )}
      </div>

      <footer
        data-testid="editor-actions"
        className="flex min-h-[56px] min-w-0 items-center justify-between gap-3 border-t border-border bg-card px-4 py-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5" role="status" aria-live="polite">
          <Badge
            variant="outline"
            className={cn(
              "shrink-0",
              editor.localTone === "success" && "border-success/40 bg-success/10 text-success",
              editor.localTone === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
              editor.localTone === "warning" && "border-warning/40 bg-warning/10 text-warning",
            )}
          >
            {editor.localLabel}
          </Badge>
          <Badge
            variant="outline"
            className={cn(
              "shrink-0",
              editor.serverTone === "success" && "border-success/40 bg-success/10 text-success",
              editor.serverTone === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
              editor.serverTone === "warning" && "border-warning/40 bg-warning/10 text-warning",
            )}
          >
            {editor.validatingCurrent && <Loader2 className="animate-spin" aria-hidden="true" />}
            {editor.serverLabel}
          </Badge>
          <button
            type="button"
            className={cn(
              "min-w-0 truncate text-left text-xs",
              editor.saveBlocked ? "text-muted-foreground hover:text-foreground" : "text-muted-foreground",
            )}
            onClick={editor.revealFirstProblem}
          >
            {editor.saveHint}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={Boolean(editor.validateBlocked) || editor.busy}
            onClick={editor.validateCurrent}
          >
            {editor.validatingCurrent && <Loader2 className="animate-spin" aria-hidden="true" />}
            校验配置
          </Button>
          <Button
            variant={editor.saveBlocked ? "outline" : "default"}
            size="sm"
            disabled={Boolean(editor.saveBlocked) || editor.busy}
            onClick={() => editor.save.mutate()}
          >
            {editor.save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            保存草稿
          </Button>
        </div>
      </footer>
    </section>
  )
}
