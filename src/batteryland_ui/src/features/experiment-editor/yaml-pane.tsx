import { autocompletion, startCompletion } from "@codemirror/autocomplete"
import { yaml } from "@codemirror/lang-yaml"
import { linter } from "@codemirror/lint"
import { EditorView, keymap } from "@codemirror/view"
import { githubDark, githubLight } from "@uiw/codemirror-theme-github"
import CodeMirror from "@uiw/react-codemirror"
import { useCallback, useEffect, useMemo, useRef } from "react"
import { useTheme } from "../../app/theme"
import type { CompletionCatalog } from "./completion"
import type { EditorDiagnostic } from "./diagnostics"
import type { HoverCatalog } from "./hover"
import {
  applyEdits,
  insertFederatedSettings,
  insertRequiredParams,
  setScalarAtPath,
  type TextEdit,
} from "./transactions"
import { configCompletion } from "./yaml-completion"
import { cursorContext, findPathEntry } from "./yaml-context"
import { configHover } from "./yaml-hover"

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

function positionForReveal(text: string, reveal: RevealRequest): number | null {
  if (typeof reveal.position === "number") return Math.max(0, Math.min(text.length, reveal.position))
  if (reveal.path) {
    const entry = findPathEntry(text, reveal.path)
    if (entry) return entry.token.valueStart
  }
  return null
}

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
  onCursorChange,
  onContextChange,
  onAction,
  onAssetNeeded,
  onJumpRequest,
  onLineJumpRequest,
  onViewReady,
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
  onCursorChange?: (position: number) => void
  onContextChange?: (context: { path: Array<string | number>; atValue: boolean }) => void
  onAction: (action: NonNullable<import("./completion").CompletionOption["action"]>) => void
  onAssetNeeded: (kind: "checkpoint") => void
  onJumpRequest: () => void
  onLineJumpRequest: () => void
  onViewReady?: (view: EditorView) => void
}) {
  const { colorMode } = useTheme()
  const viewRef = useRef<EditorView | null>(null)
  const initialApplied = useRef(false)
  const applyInitial = useCallback(
    (view: EditorView) => {
      if (!initialComplete || initialApplied.current) return
      const entry = findPathEntry(view.state.doc.toString(), initialFocusPath ?? [])
      if (!entry) return
      initialApplied.current = true
      view.dispatch({
        selection: { anchor: entry.token.valueStart },
        effects: EditorView.scrollIntoView(entry.token.valueStart, { y: "center" }),
      })
      view.focus()
      startCompletion(view)
      onCursorChange?.(entry.token.valueStart)
    },
    [initialComplete, initialFocusPath, onCursorChange],
  )

  useEffect(() => {
    const view = viewRef.current
    if (view && value) applyInitial(view)
  }, [applyInitial, value])
  const basicSetup = useMemo(
    () => ({
      lineNumbers: true,
      highlightActiveLine: true,
      highlightActiveLineGutter: true,
      bracketMatching: true,
      closeBrackets: true,
      autocompletion: false,
      foldGutter: false,
      indentOnInput: true,
    }),
    [],
  )

  const extensions = useMemo(() => {
    const lintExtension = linter(() => {
      return diagnostics.map((diagnostic) => ({
        from: diagnostic.from,
        to: diagnostic.to,
        severity: diagnostic.severity,
        message: diagnostic.message,
        source: "配置检查",
        renderMessage: diagnostic.detail
          ? () => {
              const dom = document.createElement("div")
              dom.className = "cm-diagnostic-rich"
              const title = document.createElement("div")
              title.className = "cm-diagnostic-title"
              title.textContent = diagnostic.message
              const copy = document.createElement("p")
              copy.className = "cm-diagnostic-copy"
              copy.textContent = diagnostic.detail ?? ""
              dom.append(title, copy)
              return dom
            }
          : undefined,
        actions: diagnostic.fix
          ? [
              {
                name:
                  diagnostic.fix.kind === "insertParams"
                    ? `插入 ${diagnostic.fix.names.length} 个必填项`
                    : diagnostic.fix.kind === "insertFederated"
                      ? `插入 ${diagnostic.fix.names.length} 个设置项`
                      : diagnostic.fix.kind === "taskType"
                        ? "选择任务类型"
                        : diagnostic.fix.kind === "checkpoint"
                          ? "选择源权重"
                          : "选择数据划分",
                apply: (target: EditorView) => {
                  const current = target.state.doc.toString()
                  if (diagnostic.fix?.kind === "insertParams") {
                    target.dispatch({ changes: insertRequiredParams(current, diagnostic.fix) })
                    return
                  }
                  if (diagnostic.fix?.kind === "insertFederated") {
                    const changes = insertFederatedSettings(current, diagnostic.fix.names)
                    const next = applyEdits(current, changes)
                    const entry = findPathEntry(next, ["batteryland", "federated", diagnostic.fix.names[0]])
                    target.dispatch({ changes })
                    if (entry) {
                      target.dispatch({
                        selection: { anchor: entry.token.valueStart },
                        effects: EditorView.scrollIntoView(entry.token.valueStart, { y: "center" }),
                      })
                    }
                    target.focus()
                    startCompletion(target)
                    return
                  }
                  if (diagnostic.fix?.kind === "taskType") {
                    const entry = findPathEntry(current, ["task", "type"])
                    target.dispatch({
                      selection: { anchor: entry?.token.valueStart ?? 0 },
                      effects: EditorView.scrollIntoView(entry?.token.valueStart ?? 0, { y: "center" }),
                    })
                    target.focus()
                    startCompletion(target)
                    return
                  }
                  const path =
                    diagnostic.fix?.kind === "checkpoint"
                      ? ["batteryland", "checkpoint"]
                      : ["batteryland", "split"]
                  if (diagnostic.fix?.kind === "checkpoint") onAssetNeeded("checkpoint")
                  const edits = setScalarAtPath(current, path, null)
                  const next = applyEdits(current, edits)
                  const entry = findPathEntry(next, path)
                  target.dispatch({ changes: edits })
                  if (entry) {
                    target.dispatch({
                      selection: { anchor: entry.token.valueStart },
                      effects: EditorView.scrollIntoView(entry.token.valueStart, { y: "center" }),
                    })
                  }
                  target.focus()
                  startCompletion(target)
                },
              },
            ]
          : undefined,
      }))
    })
    return [
      EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
      EditorView.editable.of(!readOnly),
      autocompletion({ activateOnTyping: true }),
      configCompletion(catalog, onAction),
      lintExtension,
      configHover(hoverCatalog),
      keymap.of([
        {
          key: "Mod-Shift-o",
          run: () => {
            onJumpRequest()
            return true
          },
        },
        {
          key: "Mod-g",
          run: () => {
            onLineJumpRequest()
            return true
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head
          onCursorChange?.(head)
          const text = update.state.doc.toString()
          onContextChange?.(cursorContext(text, head))
        }
      }),
    ]
  }, [
    ariaLabel,
    catalog,
    diagnostics,
    hoverCatalog,
    onAction,
    onAssetNeeded,
    onContextChange,
    onCursorChange,
    onJumpRequest,
    onLineJumpRequest,
    readOnly,
  ])

  const codeMirrorExtensions = useMemo(() => [yaml(), ...extensions], [extensions])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !reveal) return
    const text = view.state.doc.toString()
    const position = positionForReveal(text, reveal)
    if (position === null) return
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "center" }),
    })
    view.focus()
    if (reveal.completion) startCompletion(view)
  }, [reveal])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !pendingEdit) return
    const current = view.state.doc.toString()
    view.dispatch({ changes: pendingEdit.edits })
    const next = applyEdits(current, pendingEdit.edits)
    const entry = pendingEdit.focusPath ? findPathEntry(next, pendingEdit.focusPath) : null
    if (entry) {
      view.dispatch({
        selection: { anchor: entry.token.valueStart },
        effects: EditorView.scrollIntoView(entry.token.valueStart, { y: "center" }),
      })
    }
    view.focus()
    if (pendingEdit.complete) startCompletion(view)
    onEditApplied(pendingEdit.nonce)
  }, [pendingEdit, onEditApplied])

  return (
    <div className="code-editor">
      <CodeMirror
        aria-label={ariaLabel}
        basicSetup={basicSetup}
        extensions={codeMirrorExtensions}
        height="min(66vh, 640px)"
        maxHeight="min(66vh, 640px)"
        minHeight="490px"
        editable={!readOnly}
        onChange={onChange}
        onCreateEditor={(view) => {
          viewRef.current = view
          onViewReady?.(view)
          applyInitial(view)
        }}
        theme={colorMode === "night" ? githubDark : githubLight}
        value={value}
      />
    </div>
  )
}
