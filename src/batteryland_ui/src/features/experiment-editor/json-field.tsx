import { useEffect, useState } from "react"
import { CodeEditor } from "../../components/code-editor"

/** A parameter value edited as pretty-printed JSON; incomplete drafts stay visible. */
export function JsonFieldEditor({
  value,
  ariaLabel,
  onChange,
}: {
  value: unknown
  ariaLabel: string
  onChange: (value: unknown) => void
}) {
  const [draft, setDraft] = useState(() => safeJson(value))
  useEffect(() => setDraft(safeJson(value)), [value])
  return (
    <CodeEditor
      ariaLabel={ariaLabel}
      height="180px"
      language="json"
      onChange={(text) => {
        setDraft(text)
        try {
          onChange(JSON.parse(text))
        } catch {
          // Keep an incomplete JSON draft visible while the user edits it.
        }
      }}
      value={draft}
    />
  )
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return "{}"
  }
}
