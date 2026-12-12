import { useMemo } from "react"
import { MonacoEditor } from "./monaco/monaco-editor"

export type CodeLanguage = "json" | "python" | "text" | "yaml"

export type CodeEditorProps = {
  value: string
  language?: CodeLanguage
  readOnly?: boolean
  onChange?: (value: string) => void
  minHeight?: string
  height?: string
  ariaLabel: string
}

const languageIds: Record<CodeLanguage, string> = {
  json: "json",
  python: "python",
  text: "plaintext",
  yaml: "yaml",
}

/** Read-only code viewer used by component sources, artifacts and summaries. */
export function CodeEditor({
  value,
  language = "text",
  readOnly = false,
  onChange,
  minHeight,
  height,
  ariaLabel,
}: CodeEditorProps) {
  const displayValue = useMemo(() => {
    if (language !== "json") return value
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }, [language, value])

  return (
    <div className={`code-editor ${readOnly ? "is-readonly" : ""}`}>
      <MonacoEditor
        ariaLabel={ariaLabel}
        height={height ?? minHeight ?? "320px"}
        language={languageIds[language]}
        minHeight={minHeight}
        onChange={onChange}
        readOnly={readOnly}
        value={displayValue}
      />
    </div>
  )
}
