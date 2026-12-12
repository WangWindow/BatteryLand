import type * as MonacoApi from "monaco-editor/editor/editor.api"
import { useEffect, useRef, useState } from "react"
import { useTheme } from "../../app/theme"
import { cn } from "../../lib/utils"
import { Loading } from "../common"
import { MONACO_THEME_DARK, MONACO_THEME_LIGHT, MONO_FONT_FAMILY } from "./config"

export type MonacoHandle = {
  monaco: typeof MonacoApi
  editor: MonacoApi.editor.IStandaloneCodeEditor
}

export type MonacoEditorProps = {
  value: string
  language: string
  ariaLabel: string
  height?: string
  minHeight?: string
  readOnly?: boolean
  onChange?: (value: string) => void
  onCursorChange?: (offset: number) => void
  onReady?: (handle: MonacoHandle) => void
  onDispose?: () => void
  options?: MonacoApi.editor.IStandaloneEditorConstructionOptions
  className?: string
}

type Runtime = {
  monaco: typeof MonacoApi
  editor: MonacoApi.editor.IStandaloneCodeEditor
  model: MonacoApi.editor.ITextModel
}

function baseOptions(
  monaco: typeof MonacoApi,
  ariaLabel: string,
): MonacoApi.editor.IStandaloneEditorConstructionOptions {
  return {
    ariaLabel,
    automaticLayout: true,
    // The classic textarea input keeps the accessible textbox usable by
    // browser automation and assistive tooling on every Chromium version.
    editContext: false,
    fontFamily: MONO_FONT_FAMILY,
    fontSize: 13,
    lineHeight: 20,
    fontLigatures: false,
    minimap: { enabled: false },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    overviewRulerBorder: false,
    scrollBeyondLastLine: false,
    fixedOverflowWidgets: true,
    allowOverflow: true,
    wordBasedSuggestions: "off",
    glyphMargin: false,
    folding: false,
    lineDecorationsWidth: 12,
    lineNumbersMinChars: 3,
    padding: { top: 10, bottom: 10 },
    renderLineHighlight: "line",
    smoothScrolling: true,
    cursorBlinking: "smooth",
    contextmenu: true,
    links: false,
    colorDecorators: false,
    bracketPairColorization: { enabled: false },
    guides: { bracketPairs: false, indentation: true, highlightActiveIndentation: false },
    stickyScroll: { enabled: false },
    "semanticHighlighting.enabled": false,
    inlayHints: { enabled: "off" },
    codeLens: false,
    renderWhitespace: "none",
    showFoldingControls: "never",
    matchBrackets: "always",
    occurrencesHighlight: "off",
    selectionHighlight: false,
    mouseWheelZoom: false,
    scrollbar: {
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      useShadows: false,
      alwaysConsumeMouseWheel: false,
    },
    suggest: {
      showWords: false,
      showStatusBar: true,
      preview: true,
      insertMode: "insert",
    },
    quickSuggestions: { other: true, comments: false, strings: false },
    quickSuggestionsDelay: 80,
    suggestOnTriggerCharacters: false,
    acceptSuggestionOnEnter: "on",
    tabCompletion: "off",
    hover: { delay: 250, sticky: true, above: false },
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.OnCode },
  }
}

/**
 * One local Monaco surface.  The editor and its worker are imported lazily the
 * first time a code view is shown, so the main bundle never contains Monaco.
 */
export function MonacoEditor({
  value,
  language,
  ariaLabel,
  height = "320px",
  minHeight,
  readOnly = false,
  onChange,
  onCursorChange,
  onReady,
  onDispose,
  options,
  className,
}: MonacoEditorProps) {
  const { resolvedMode } = useTheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const runtimeRef = useRef<Runtime | null>(null)
  const [ready, setReady] = useState(false)
  const propsRef = useRef({
    value,
    ariaLabel,
    readOnly,
    onChange,
    onCursorChange,
    onReady,
    onDispose,
    options,
    mode: resolvedMode,
  })
  propsRef.current = {
    value,
    ariaLabel,
    readOnly,
    onChange,
    onCursorChange,
    onReady,
    onDispose,
    options,
    mode: resolvedMode,
  }
  const createdOptions = useRef(options)

  // Create the editor once; props are read through refs so later renders do
  // not recreate the model, dismiss popups or lose undo history.
  useEffect(() => {
    let disposed = false
    void (async () => {
      const runtime = await import("./monaco")
      const monaco = await runtime.loadMonaco()
      const host = hostRef.current
      if (disposed || !host) return
      const current = propsRef.current
      const model = monaco.editor.createModel(current.value, language)
      const editor = monaco.editor.create(host, {
        ...baseOptions(monaco, current.ariaLabel),
        ...createdOptions.current,
        model,
        theme: current.mode === "dark" ? MONACO_THEME_DARK : MONACO_THEME_LIGHT,
        readOnly: current.readOnly,
        domReadOnly: current.readOnly,
        renderLineHighlight: current.readOnly ? "none" : "line",
      })
      runtimeRef.current = { monaco, editor, model }
      editor.onDidChangeModelContent(() => {
        propsRef.current.onChange?.(editor.getValue())
      })
      editor.onDidChangeCursorPosition((event) => {
        propsRef.current.onCursorChange?.(model.getOffsetAt(event.position))
      })
      monaco.editor.setTheme(current.mode === "dark" ? MONACO_THEME_DARK : MONACO_THEME_LIGHT)
      setReady(true)
      propsRef.current.onReady?.({ monaco, editor })
    })()
    return () => {
      disposed = true
      propsRef.current.onDispose?.()
      runtimeRef.current?.editor.dispose()
      runtimeRef.current?.model.dispose()
      runtimeRef.current = null
    }
  }, [language])

  // A changed controlled value is a whole-document replacement (import,
  // template, external transaction); typing already updated the model itself.
  useEffect(() => {
    if (!ready) return
    const runtime = runtimeRef.current
    if (!runtime) return
    if (runtime.editor.getValue() === value) return
    // Whole-document replacements (import, template) stay a normal undoable
    // edit instead of resetting the model and its undo history.
    runtime.editor.pushUndoStop()
    runtime.editor.executeEdits("experiment-editor-external", [
      { range: runtime.model.getFullModelRange(), text: value },
    ])
    runtime.editor.pushUndoStop()
  }, [ready, value])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime) return
    runtime.editor.updateOptions({
      readOnly,
      domReadOnly: readOnly,
      renderLineHighlight: readOnly ? "none" : "line",
    })
  }, [readOnly])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime) return
    runtime.monaco.editor.setTheme(resolvedMode === "dark" ? MONACO_THEME_DARK : MONACO_THEME_LIGHT)
  }, [resolvedMode])

  return (
    <div
      className={cn("relative", className)}
      style={{ height, minHeight }}
      data-monaco-surface=""
      aria-busy={!ready}
    >
      <div ref={hostRef} className="absolute inset-0" />
      {ready ? null : (
        <div className="absolute inset-0 flex items-center justify-center bg-inherit">
          <Loading label="正在加载编辑器" />
        </div>
      )}
    </div>
  )
}
