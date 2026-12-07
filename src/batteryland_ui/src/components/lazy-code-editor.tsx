import { lazy, Suspense } from "react"
import type { CodeEditorProps } from "./code-editor"
import { Loading } from "./common"

const CodeEditor = lazy(() => import("./code-editor").then((module) => ({ default: module.CodeEditor })))

/**
 * CodeMirror is only needed once a code surface is shown. Keeping the import
 * dynamic leaves the editor out of route chunks; the fallback reserves the
 * editor height so opening a code surface does not move the layout.
 */
export function LazyCodeEditor({ fallbackHeight, ...props }: CodeEditorProps & { fallbackHeight: string }) {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center" style={{ height: fallbackHeight }}>
          <Loading label="正在加载编辑器" />
        </div>
      }
    >
      <CodeEditor {...props} />
    </Suspense>
  )
}
