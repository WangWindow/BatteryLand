import { App, Button, Select } from "antd"
import { FileDiff, Save, WrapText } from "lucide-react"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { type LocalDocument, saveCopy } from "./documents"
import { monaco } from "./monaco"
import "./editor.css"

interface EditorProps {
  doc: LocalDocument
  dark: boolean
  onChange: (doc: LocalDocument) => void
}
const languages = monaco.languages
  .getLanguages()
  .map(({ id, aliases }) => ({ value: id, label: aliases?.[0] ?? id }))
  .sort((a, b) => a.label.localeCompare(b.label))

export default function TextEditor({ doc, dark, onChange }: EditorProps) {
  const { message } = App.useApp()
  const box = useRef<HTMLDivElement>(null)
  const [language, setLanguage] = useState(doc.model?.getLanguageId())
  const [diff, setDiff] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cursor, setCursor] = useState({ lineNumber: 1, column: 1 })
  const [issues, setIssues] = useState<monaco.editor.IMarker[]>([])
  const active = useRef<monaco.editor.IStandaloneCodeEditor>(null)

  async function save() {
    const model = doc.model
    if (!model || saving) return
    const version = model.getAlternativeVersionId()
    const text = model.getValue(undefined, true)
    setSaving(true)
    try {
      const result = await saveCopy(doc.name, text)
      if (!model.isDisposed()) {
        doc.saved = text
        doc.savedVersion = version
        setDiff(false)
        onChange(doc)
      }
      message.success(result)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        message.error("另存失败，请检查目标文件的写入权限。")
    } finally {
      setSaving(false)
    }
  }
  const saveCommand = useEffectEvent(save)
  const notify = useEffectEvent(() => onChange(doc))
  const wordWrap = useEffectEvent(() => (wrap ? "on" : "off"))

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs")
  }, [dark])

  useEffect(() => {
    if (!box.current) return
    if (!doc.model) {
      doc.model = monaco.editor.createModel(doc.saved, undefined, monaco.Uri.file(`/local/${doc.id}/${doc.name}`))
      doc.savedVersion = doc.model.getAlternativeVersionId()
    }
    const model = doc.model
    setLanguage(model.getLanguageId())
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      wordWrap: wordWrap(),
      minimap: { enabled: false },
      fontSize: 14,
      lineHeight: 22,
      padding: { top: 8 },
      scrollBeyondLastLine: false,
      fontFamily: '"Cascadia Mono", Consolas, "Noto Sans Mono", monospace',
      links: false,
      contextmenu: true,
      fixedOverflowWidgets: true,
      ariaLabel: doc.name,
    }
    const original = diff ? monaco.editor.createModel(doc.saved, model.getLanguageId()) : undefined
    const comparison = diff
      ? monaco.editor.createDiffEditor(box.current, {
          ...options,
          originalEditable: false,
          useInlineViewWhenSpaceIsLimited: true,
        })
      : undefined
    if (comparison && original) comparison.setModel({ original, modified: model })
    const editor = comparison?.getModifiedEditor() ?? monaco.editor.create(box.current, { ...options, model })
    active.current = editor
    if (doc.view) editor.restoreViewState(doc.view)
    const updateIssues = () => setIssues(monaco.editor.getModelMarkers({ resource: model.uri }))
    const events = [
      model.onDidChangeContent(notify),
      editor.onDidChangeCursorPosition((event) => setCursor(event.position)),
      monaco.editor.onDidChangeMarkers((resources) => {
        if (resources.some((uri) => uri.toString() === model.uri.toString())) updateIssues()
      }),
    ]
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveCommand)
    updateIssues()
    setCursor(editor.getPosition() ?? { lineNumber: 1, column: 1 })
    editor.focus()
    return () => {
      if (!model.isDisposed()) doc.view = editor.saveViewState() ?? undefined
      for (const event of events) event.dispose()
      if (comparison) comparison.dispose()
      else editor.dispose()
      original?.dispose()
      active.current = null
    }
  }, [doc, diff])
  useEffect(() => {
    active.current?.updateOptions({ wordWrap: wrap ? "on" : "off" })
  }, [wrap])

  const first = issues[0]
  return (
    <div className="text-editor">
      <header>
        <span className="truncate" title={doc.name}>
          本机 · {doc.name}
        </span>
        <div className="spacer" />
        <Button
          type={wrap ? "primary" : "text"}
          aria-pressed={wrap}
          title="自动换行"
          aria-label="自动换行"
          icon={<WrapText size={16} />}
          onClick={() => setWrap(!wrap)}
        />
        <Button
          type={diff ? "primary" : "text"}
          aria-pressed={diff}
          title="与上次保存的文本比较"
          aria-label="显示更改"
          icon={<FileDiff size={16} />}
          onClick={() => setDiff(!diff)}
        >
          <span className="desktop">显示更改</span>
        </Button>
        <Button icon={<Save size={15} />} title="另存 (Ctrl+S)" loading={saving} onClick={() => void save()}>
          另存
        </Button>
      </header>
      <div ref={box} className="monaco-host" />
      <footer>
        {first && (
          <button
            type="button"
            title={first.message}
            className="issue truncate"
            onClick={() => {
              active.current?.setPosition({ lineNumber: first.startLineNumber, column: first.startColumn })
              active.current?.revealLineInCenter(first.startLineNumber)
              active.current?.focus()
            }}
          >
            {issues.length} 个问题 · {first.message}
          </button>
        )}
        <div className="spacer" />
        <span>
          行 {cursor.lineNumber}，列 {cursor.column}
        </span>
        <span>UTF-8</span>
        <Select
          size="small"
          variant="borderless"
          aria-label="文件语言"
          value={language}
          options={languages}
          showSearch={{ optionFilterProp: "label" }}
          onChange={(value) => {
            if (doc.model) monaco.editor.setModelLanguage(doc.model, value)
            setLanguage(value)
          }}
        />
      </footer>
    </div>
  )
}
