import { useEffect, useEffectEvent, useRef } from "react"
import type { Problem } from "../../contracts/compute/config"
import { yamlLimit } from "../../contracts/http/experiments"
import { type EditorTarget, type Hints, locate, registerHints } from "./completions"
import { bindSave, monaco } from "./monaco"
import { fieldsIn } from "./yamlFields"

interface Props {
  text: string
  original?: string
  problems?: Problem[]
  dark: boolean
  suspended?: boolean
  onEdit?: (value: string) => void
  onSave?: () => void
  hints?: Hints
  target?: EditorTarget
  onField?: (key: string) => void
}

export default function ConfigEditor({
  text,
  original,
  problems,
  dark,
  suspended,
  onEdit,
  onSave,
  hints,
  target,
  onField,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const ref = useRef<monaco.editor.ITextModel>(null)
  const control = useRef<monaco.editor.IStandaloneCodeEditor>(null)
  const readOnly = !onEdit
  const latest = useEffectEvent(() => text)
  const changed = useEffectEvent((value: string) => onEdit?.(value))
  const getHints = useEffectEvent(() => hints)
  const cursorChanged = useEffectEvent((field: string) => onField?.(field))
  const save = useEffectEvent(() => onSave?.())

  useEffect(() => {
    if (!host.current) return
    // The YAML and diff views edit one document, including its undo stack.
    const model = ref.current ?? monaco.editor.createModel(latest(), "yaml")
    ref.current = model
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      fontSize: 14,
      lineHeight: 22,
      automaticLayout: true,
      minimap: { enabled: false },
      links: false,
      scrollBeyondLastLine: false,
      readOnly,
      fixedOverflowWidgets: true,
      wordBasedSuggestions: "off",
      suggest: { showWords: false, insertMode: "replace" },
      padding: { top: 8 },
      ariaLabel: "实验配置 YAML",
    }
    const base = original !== undefined ? monaco.editor.createModel(original, "yaml") : undefined
    const diff = base
      ? monaco.editor.createDiffEditor(host.current, {
          ...options,
          originalEditable: false,
          useInlineViewWhenSpaceIsLimited: true,
        })
      : undefined
    if (base && diff) diff.setModel({ original: base, modified: model })
    const editor = diff?.getModifiedEditor() ?? monaco.editor.create(host.current, { ...options, model })
    control.current = editor
    const subscription = model.onDidChangeContent(() => changed(model.getValue()))
    const release = readOnly ? undefined : registerHints(model, getHints)
    let previous = 0
    let fields: ReturnType<typeof fieldsIn> | undefined
    const cursor = editor.onDidChangeCursorPosition(({ position }) => {
      if (model.getValueLength() > yamlLimit) return
      if (previous !== model.getVersionId()) {
        fields = fieldsIn(model.getValue())
        previous = model.getVersionId()
      }
      const field = fields?.at(position.lineNumber, position.column)
      if (field) cursorChanged(field.path)
    })
    const initial = fieldsIn(model.getValue()).at(1, 1)
    if (initial) cursorChanged(initial.path)
    const shortcut = readOnly ? undefined : bindSave(editor, save)
    return () => {
      control.current = null
      cursor.dispose()
      release?.()
      subscription.dispose()
      shortcut?.dispose()
      if (diff) diff.dispose()
      else editor.dispose()
      base?.dispose()
    }
  }, [original, readOnly])
  useEffect(
    () => () => {
      ref.current?.dispose()
      ref.current = null
    },
    [],
  )
  useEffect(() => {
    control.current?.updateOptions({ readOnly: readOnly || !!suspended })
  }, [suspended, readOnly])
  useEffect(() => monaco.editor.setTheme(dark ? "vs-dark" : "vs"), [dark])
  useEffect(() => {
    const model = ref.current
    if (!model) return
    if (model.getValue() !== text) {
      model.pushStackElement()
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
      model.pushStackElement()
    }
    monaco.editor.setModelMarkers(
      model,
      "batteryland",
      (problems ?? []).map((problem) => ({
        severity: monaco.MarkerSeverity.Error,
        message: problem.message,
        startLineNumber: problem.line,
        startColumn: problem.column,
        endLineNumber: problem.line,
        endColumn: model.getLineMaxColumn(Math.min(model.getLineCount(), problem.line)),
      })),
    )
  }, [text, problems])
  useEffect(() => {
    if (control.current && target) locate(control.current, target)
  }, [target])
  return <div className="config-editor" ref={host} />
}
