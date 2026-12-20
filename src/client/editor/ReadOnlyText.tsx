import { useEffect, useRef } from "react"
import { monaco } from "./monaco"

// A JSON Lines file contains multiple roots. Highlight it without the single-document JSON validator.
monaco.languages.register({ id: "json-lines", extensions: [".jsonl", ".ndjson"] })
monaco.languages.setMonarchTokensProvider("json-lines", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "string.key.json"],
      [/"(?:[^"\\]|\\.)*"/, "string.value.json"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/[{}[\],:]/, "delimiter"],
    ],
  },
})
monaco.languages.register({ id: "run-log", extensions: [".log"] })
monaco.languages.setMonarchTokensProvider("run-log", {
  ignoreCase: true,
  tokenizer: {
    root: [
      [/\b(?:error|critical|fatal|exception|traceback|failed)\b/, "invalid"],
      [/\b(?:warn|warning)\b/, "keyword"],
      [/\b(?:info|debug|success)\b/, "type"],
      [/\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b/, "comment"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?%?/, "number"],
    ],
  },
})

export default function ReadOnlyText({ name, text, dark }: { name: string; text: string; dark: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => monaco.editor.setTheme(dark ? "vs-dark" : "vs"), [dark])
  useEffect(() => {
    if (!box.current) return
    const uri = monaco.Uri.from({ scheme: "inmemory", path: `/artifacts/${crypto.randomUUID()}/${name}` })
    const model = monaco.editor.createModel(text, undefined, uri)
    const editor = monaco.editor.create(box.current, {
      model,
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      wordWrap: "on",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      padding: { top: 8 },
      fontSize: 14,
      lineHeight: 22,
      fontFamily: '"Cascadia Mono", Consolas, "Noto Sans Mono", monospace',
      links: false,
      ariaLabel: `${name}（只读）`,
    })
    return () => {
      editor.dispose()
      model.dispose()
    }
  }, [name, text])
  return <div ref={box} className="monaco-host" />
}
