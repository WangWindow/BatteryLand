import { useEffect, useRef } from "react"
import { monaco } from "../../editor/monaco"

interface Props {
  source: string
  filename: string
  dark: boolean
}

export default function SourceViewer({ source, filename, dark }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const model = monaco.editor.createModel(source, filename.endsWith(".ts") ? "typescript" : "python")
    const editor = monaco.editor.create(ref.current, {
      model,
      ariaLabel: filename,
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      links: false,
      fontSize: 13,
      lineHeight: 21,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
    })
    return () => {
      editor.dispose()
      model.dispose()
    }
  }, [source, filename])
  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs")
  }, [dark])
  return <div className="component-viewer" ref={ref} />
}
