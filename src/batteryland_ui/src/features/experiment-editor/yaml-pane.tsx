import type * as MonacoApi from "monaco-editor/editor/editor.api"
import { useCallback, useEffect, useRef, useState } from "react"
import { MonacoEditor, type MonacoHandle } from "../../components/monaco/monaco-editor"
import type { CandidateControls, CursorCandidates } from "./candidates"
import { candidatesAt } from "./candidates"
import type { CompletionCatalog } from "./completion"
import type { EditorDiagnostic } from "./diagnostics"
import {
  type AdapterCodeAction,
  type AdapterCompletionItem,
  type AdapterMarker,
  completionItemEdits,
  completionItemsAt,
  createTextDocument,
  type DocPosition,
  hoverContentAt,
  markersForDiagnostics,
  quickFixesAt,
} from "./editor-adapters"
import type { HoverCatalog } from "./hover"
import type { TextEdit } from "./transactions"
import { cursorContext, findPathEntry } from "./yaml-context"

export type RevealRequest = {
  nonce: number
  position?: number
  path?: Array<string | number>
  completion?: boolean
}

export type PendingEdit = {
  nonce: number
  edits: TextEdit[]
  /** Focus the value of this path after applying (used by quick fixes). */
  focusPath?: Array<string | number>
  complete?: boolean
}

const completionKinds: Record<AdapterCompletionItem["kind"], MonacoApi.languages.CompletionItemKind> = {
  scope: 8, // Module
  type: 5, // Class
  task: 5, // Class
  param: 9, // Property
  key: 9, // Property
  value: 13, // Value
}

let commandSequence = 0

function positionForReveal(text: string, reveal: RevealRequest): number | null {
  if (typeof reveal.position === "number") return Math.max(0, Math.min(text.length, reveal.position))
  if (reveal.path) {
    const entry = findPathEntry(text, reveal.path)
    if (entry) return entry.token.valueStart
  }
  return null
}

function requestSuggest(handle: MonacoHandle): void {
  if (!handle.editor.getModel() || !handle.editor.hasTextFocus()) return
  handle.editor.trigger("experiment-editor", "editor.action.triggerSuggest", {})
}

function focusOffset(handle: MonacoHandle, offset: number, complete: boolean): void {
  const model = handle.editor.getModel()
  if (!model) return
  const position = model.getPositionAt(Math.max(0, Math.min(model.getValueLength(), offset)))
  handle.editor.setPosition(position)
  handle.editor.revealPositionInCenter(position)
  handle.editor.focus()
  if (complete) requestSuggest(handle)
}

function focusPath(handle: MonacoHandle, path: Array<string | number>, complete: boolean): void {
  const model = handle.editor.getModel()
  if (!model) return
  const entry = findPathEntry(model.getValue(), path)
  if (!entry) return
  focusOffset(handle, entry.token.valueStart, complete)
}

function applyTextEdits(handle: MonacoHandle, edits: TextEdit[]): void {
  if (edits.length === 0) return
  const model = handle.editor.getModel()
  if (!model) return
  const operations = edits.map((edit) => {
    const start = model.getPositionAt(Math.max(0, Math.min(model.getValueLength(), edit.from)))
    const end = model.getPositionAt(Math.max(0, Math.min(model.getValueLength(), edit.to)))
    return {
      range: new handle.monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
      text: edit.insert,
    }
  })
  handle.editor.pushUndoStop()
  handle.editor.executeEdits("experiment-editor", operations)
  handle.editor.pushUndoStop()
}

type EditorCommandPayload =
  | { kind: "completion"; item: AdapterCompletionItem }
  | { kind: "fix"; action: AdapterCodeAction }

function markerRange(marker: AdapterMarker): {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
} {
  return {
    startLineNumber: marker.range.start.lineNumber,
    startColumn: marker.range.start.column,
    endLineNumber: marker.range.end.lineNumber,
    endColumn: marker.range.end.column,
  }
}

function monacoPosition(position: DocPosition): { lineNumber: number; column: number } {
  return { lineNumber: position.lineNumber, column: position.column }
}

/**
 * The experiment YAML editor: Monaco providers delegate to the pure adapters,
 * so parsing, candidates, diagnostics and edits stay in the existing modules.
 */
export function YamlPane({
  value,
  onChange,
  readOnly,
  diagnostics,
  catalog,
  hoverCatalog,
  initialFocusPath,
  initialComplete = false,
  ariaLabel,
  reveal,
  pendingEdit,
  onEditApplied,
  onContextChange,
  onCandidatesChange,
  onControlsReady,
  onAction,
  onAssetNeeded,
  onJumpRequest,
  onLineJumpRequest,
}: {
  value: string
  onChange: (value: string) => void
  readOnly: boolean
  diagnostics: EditorDiagnostic[]
  catalog: CompletionCatalog
  hoverCatalog: HoverCatalog
  initialFocusPath?: Array<string | number>
  initialComplete?: boolean
  ariaLabel: string
  reveal: RevealRequest | null
  pendingEdit: PendingEdit | null
  onEditApplied: (nonce: number) => void
  onContextChange?: (context: { path: Array<string | number>; atValue: boolean }) => void
  onCandidatesChange?: (candidates: CursorCandidates | null) => void
  onControlsReady?: (controls: CandidateControls | null) => void
  onAction: (action: NonNullable<import("./completion").CompletionOption["action"]>) => void
  onAssetNeeded: (kind: "checkpoint") => void
  onJumpRequest: () => void
  onLineJumpRequest: () => void
}) {
  const [runtime, setRuntime] = useState<MonacoHandle | null>(null)
  const providersRef = useRef<Array<{ dispose(): void }>>([])
  const initialAppliedRef = useRef(false)
  const appliedEditRef = useRef<number | null>(null)
  const pendingSuggestRef = useRef(false)
  const reportCandidatesRef = useRef<
    ((catalog?: CompletionCatalog, diagnostics?: EditorDiagnostic[]) => void) | null
  >(null)

  const catalogRef = useRef(catalog)
  const hoverCatalogRef = useRef(hoverCatalog)
  const diagnosticsRef = useRef(diagnostics)
  const handlersRef = useRef({
    onChange,
    onEditApplied,
    onContextChange,
    onCandidatesChange,
    onControlsReady,
    onAction,
    onAssetNeeded,
    onJumpRequest,
    onLineJumpRequest,
  })
  catalogRef.current = catalog
  hoverCatalogRef.current = hoverCatalog
  diagnosticsRef.current = diagnostics
  handlersRef.current = {
    onChange,
    onEditApplied,
    onContextChange,
    onCandidatesChange,
    onControlsReady,
    onAction,
    onAssetNeeded,
    onJumpRequest,
    onLineJumpRequest,
  }

  const disposeProviders = useCallback(() => {
    for (const provider of providersRef.current) provider.dispose()
    providersRef.current = []
  }, [])

  const handleReady = useCallback(
    (handle: MonacoHandle) => {
      disposeProviders()
      initialAppliedRef.current = false
      const { monaco, editor } = handle
      const model = editor.getModel()
      if (!model) return
      const commandId = `batteryland.experimentEditor.${commandSequence}`
      commandSequence += 1
      const providers = providersRef.current

      const applyCompletionItem = (item: AdapterCompletionItem) => {
        if (item.action) {
          handlersRef.current.onAction(item.action)
          return
        }
        applyTextEdits(handle, completionItemEdits(item))
        if (!item.secondaryEdits?.length) {
          const current = editor.getModel()
          if (current) {
            const end = Math.max(
              0,
              Math.min(current.getValueLength(), item.range.from + item.insertText.length),
            )
            editor.setPosition(current.getPositionAt(end))
          }
        }
        editor.focus()
      }

      const applyFix = (action: AdapterCodeAction) => {
        if (action.requestAsset) handlersRef.current.onAssetNeeded(action.requestAsset)
        applyTextEdits(handle, action.edits)
        if (action.focusPath) focusPath(handle, action.focusPath, Boolean(action.complete))
        else if (!action.complete) editor.focus()
        if (action.complete && action.requestAsset && catalogRef.current.checkpoints.length === 0) {
          pendingSuggestRef.current = true
        }
      }

      const runCommand = (payload: EditorCommandPayload) => {
        if (payload.kind === "completion") applyCompletionItem(payload.item)
        else applyFix(payload.action)
      }

      providers.push(
        monaco.editor.addCommand({
          id: commandId,
          run: (_accessor: unknown, ...args: unknown[]) => {
            const payload = args[0] as EditorCommandPayload | undefined
            if (payload) runCommand(payload)
          },
        }),
      )

      providers.push(
        monaco.languages.registerCompletionItemProvider("yaml", {
          provideCompletionItems: (providerModel, position) => {
            if (providerModel !== editor.getModel()) return { suggestions: [] }
            const document = createTextDocument(providerModel.getValue())
            const list = completionItemsAt(document, document.positionToOffset(position), catalogRef.current)
            if (!list) return { suggestions: [] }
            return {
              suggestions: list.items.map((item): MonacoApi.languages.CompletionItem => {
                const start = document.offsetToPosition(item.range.from)
                const end = document.offsetToPosition(item.range.to)
                const followUp = Boolean(item.action ?? item.secondaryEdits?.length)
                return {
                  label: item.label,
                  kind: completionKinds[item.kind],
                  detail: item.detail,
                  documentation: item.documentation ? { value: item.documentation } : undefined,
                  insertText: item.insertText,
                  range: {
                    startLineNumber: start.lineNumber,
                    startColumn: start.column,
                    endLineNumber: end.lineNumber,
                    endColumn: end.column,
                  },
                  filterText: item.label,
                  sortText: item.sortText,
                  command: followUp
                    ? {
                        id: commandId,
                        title: item.label,
                        arguments: [{ kind: "completion", item }],
                      }
                    : undefined,
                }
              }),
            }
          },
        }),
      )

      providers.push(
        monaco.languages.registerHoverProvider("yaml", {
          provideHover: (providerModel, position) => {
            if (providerModel !== editor.getModel()) return null
            const document = createTextDocument(providerModel.getValue())
            const hover = hoverContentAt(
              document,
              document.positionToOffset(position),
              hoverCatalogRef.current,
            )
            if (!hover) return null
            const start = monacoPosition(hover.range.start)
            const end = monacoPosition(hover.range.end)
            return {
              contents: [{ value: hover.contents }],
              range: {
                startLineNumber: start.lineNumber,
                startColumn: start.column,
                endLineNumber: end.lineNumber,
                endColumn: end.column,
              },
            }
          },
        }),
      )

      providers.push(
        monaco.languages.registerCodeActionProvider("yaml", {
          provideCodeActions: (providerModel, range) => {
            if (providerModel !== editor.getModel()) return { actions: [], dispose: () => {} }
            const document = createTextDocument(providerModel.getValue())
            const offset = document.positionToOffset(range.getStartPosition())
            const actions = quickFixesAt(document, offset, diagnosticsRef.current)
            return {
              actions: actions.map(
                (action): MonacoApi.languages.CodeAction => ({
                  title: action.title,
                  kind: "quickfix",
                  isPreferred: true,
                  command: {
                    id: commandId,
                    title: action.title,
                    arguments: [{ kind: "fix", action }],
                  },
                }),
              ),
              dispose: () => {},
            }
          },
        }),
      )

      const reportCandidates = (
        nextCatalog: CompletionCatalog = catalogRef.current,
        nextDiagnostics: EditorDiagnostic[] = diagnosticsRef.current,
      ) => {
        const current = editor.getModel()
        const position = editor.getPosition()
        if (!current || !position) return
        handlersRef.current.onCandidatesChange?.(
          candidatesAt(
            createTextDocument(current.getValue()),
            current.getOffsetAt(position),
            nextCatalog,
            nextDiagnostics,
          ),
        )
      }
      reportCandidatesRef.current = reportCandidates
      const reportCursor = () => {
        const current = editor.getModel()
        const position = editor.getPosition()
        if (!current || !position) return
        handlersRef.current.onContextChange?.(
          cursorContext(current.getValue(), current.getOffsetAt(position)),
        )
        reportCandidates()
      }
      providers.push(editor.onDidChangeCursorPosition(reportCursor))
      providers.push(editor.onDidChangeModelContent(reportCursor))

      handlersRef.current.onControlsReady?.({ accept: applyCompletionItem, applyFix })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyO, () =>
        handlersRef.current.onJumpRequest(),
      )
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyG, () =>
        handlersRef.current.onLineJumpRequest(),
      )

      // Monaco keeps the documentation pane collapsed until the user toggles
      // it.  The previous editor always showed the selected candidate's
      // information, so expand it once per editor session; the preference then
      // persists for later suggestion widgets.
      let docsExpanded = false
      let docsTimer: number | null = null
      const maybeExpandDocs = () => {
        if (docsExpanded) return
        const widget = editor.getDomNode()?.querySelector(".suggest-widget")
        if (!widget?.classList.contains("visible")) return
        if (widget.classList.contains("shows-details")) {
          docsExpanded = true
          return
        }
        if (!widget.querySelector(".monaco-list-row.focused")) return
        docsExpanded = true
        editor.trigger("experiment-editor", "toggleSuggestionDetails", {})
      }
      const docsObserver = new MutationObserver(() => {
        if (docsExpanded) {
          docsObserver.disconnect()
          return
        }
        if (docsTimer !== null) window.clearTimeout(docsTimer)
        docsTimer = window.setTimeout(maybeExpandDocs, 40)
      })
      const editorNode = editor.getDomNode()
      if (editorNode) {
        docsObserver.observe(editorNode, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class"],
        })
      }
      providers.push({
        dispose: () => {
          docsObserver.disconnect()
          if (docsTimer !== null) window.clearTimeout(docsTimer)
        },
      })

      setRuntime(handle)
    },
    [disposeProviders],
  )

  const handleDispose = useCallback(() => {
    disposeProviders()
    reportCandidatesRef.current = null
    setRuntime(null)
  }, [disposeProviders])

  useEffect(() => () => disposeProviders(), [disposeProviders])

  useEffect(() => {
    if (!runtime || !initialComplete || initialAppliedRef.current) return
    const handle = runtime
    const text = handle.editor.getValue()
    if (!text.trim()) return
    const path = initialFocusPath ?? ["task", "type"]
    if (!findPathEntry(text, path)) return
    initialAppliedRef.current = true
    focusPath(handle, path, true)
  }, [runtime, initialComplete, initialFocusPath])

  useEffect(() => {
    if (!reveal || !runtime) return
    const position = positionForReveal(runtime.editor.getValue(), reveal)
    if (position === null) return
    focusOffset(runtime, position, Boolean(reveal.completion))
  }, [reveal, runtime])

  useEffect(() => {
    if (!pendingEdit || !runtime || appliedEditRef.current === pendingEdit.nonce) return
    appliedEditRef.current = pendingEdit.nonce
    applyTextEdits(runtime, pendingEdit.edits)
    if (pendingEdit.focusPath) {
      focusPath(runtime, pendingEdit.focusPath, Boolean(pendingEdit.complete))
    } else if (pendingEdit.complete) {
      runtime.editor.focus()
      requestSuggest(runtime)
    }
    handlersRef.current.onEditApplied(pendingEdit.nonce)
  }, [pendingEdit, runtime])

  useEffect(() => {
    if (!pendingSuggestRef.current) return
    if (catalog.checkpoints.length === 0) return
    pendingSuggestRef.current = false
    if (runtime) {
      runtime.editor.focus()
      requestSuggest(runtime)
    }
  }, [catalog, runtime])

  // Declarations and component schemas arrive after the editor is mounted;
  // refresh the discovery rail for the unchanged cursor position.
  useEffect(() => {
    if (!runtime) return
    reportCandidatesRef.current?.(catalog, diagnostics)
  }, [catalog, diagnostics, runtime])

  useEffect(() => {
    if (!runtime) return
    const model = runtime.editor.getModel()
    if (!model) return
    const document = createTextDocument(model.getValue())
    const markers = markersForDiagnostics(document, diagnostics)
    runtime.monaco.editor.setModelMarkers(
      model,
      "batteryland",
      markers.map((marker) => ({
        ...markerRange(marker),
        severity:
          marker.severity === "error"
            ? runtime.monaco.MarkerSeverity.Error
            : runtime.monaco.MarkerSeverity.Warning,
        message: marker.message,
        source: marker.source,
      })),
    )
  }, [diagnostics, runtime])

  return (
    <div className="code-editor">
      <MonacoEditor
        ariaLabel={ariaLabel}
        className="border-none"
        height="min(66vh, 640px)"
        language="yaml"
        minHeight="490px"
        onChange={onChange}
        onDispose={handleDispose}
        onReady={handleReady}
        options={{
          lineNumbers: "on",
          glyphMargin: false,
          folding: false,
          renderLineHighlight: readOnly ? "none" : "line",
          suggest: {
            showWords: false,
            showStatusBar: true,
            preview: true,
            insertMode: "insert",
          },
          quickSuggestions: { other: true, comments: false, strings: false },
          suggestOnTriggerCharacters: false,
          lightbulb: { enabled: "onCode" as MonacoApi.editor.ShowLightbulbIconMode },
          hover: { delay: 250, sticky: true, above: false },
        }}
        readOnly={readOnly}
        value={value}
      />
    </div>
  )
}
