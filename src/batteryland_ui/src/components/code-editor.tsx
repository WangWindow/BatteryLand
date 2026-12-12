import { json } from "@codemirror/lang-json"
import { python } from "@codemirror/lang-python"
import { yaml } from "@codemirror/lang-yaml"
import { githubDark, githubLight } from "@uiw/codemirror-theme-github"
import type { Extension } from "@uiw/react-codemirror"
import CodeMirror from "@uiw/react-codemirror"
import { useMemo } from "react"
import { useTheme } from "../app/theme"

export type CodeLanguage = "json" | "python" | "text" | "yaml"

export type CodeEditorProps = {
  value: string
  language?: CodeLanguage
  readOnly?: boolean
  onChange?: (value: string) => void
  minHeight?: string
  height?: string
  ariaLabel: string
  /** Extra CodeMirror extensions, e.g. completion and lint for YAML configs. */
  extensions?: Extension[]
}

export function CodeEditor({
  value,
  language = "text",
  readOnly = false,
  onChange,
  minHeight,
  height,
  ariaLabel,
  extensions = [],
}: CodeEditorProps) {
  const { colorMode } = useTheme()
  // Inline object identities would reconfigure CodeMirror on every parent
  // re-render and dismiss popups/tooltips, so keep them referentially stable.
  const basicSetup = useMemo(() => ({ lineNumbers: true, highlightActiveLine: !readOnly }), [readOnly])
  const baseExtensions = useMemo(() => {
    if (language === "yaml") return [yaml(), ...extensions]
    if (language === "json") return [json()]
    if (language === "python") return [python()]
    return []
  }, [language, extensions])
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
      <CodeMirror
        aria-label={ariaLabel}
        basicSetup={basicSetup}
        editable={!readOnly}
        extensions={baseExtensions}
        height={height}
        maxHeight={height}
        minHeight={minHeight}
        onChange={onChange}
        readOnly={readOnly}
        theme={colorMode === "night" ? githubDark : githubLight}
        value={displayValue}
      />
    </div>
  )
}
