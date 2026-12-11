import { yaml } from "@codemirror/lang-yaml"
import { linter } from "@codemirror/lint"
import { EditorView } from "@codemirror/view"
import { githubDark, githubLight } from "@uiw/codemirror-theme-github"
import CodeMirror from "@uiw/react-codemirror"
import { useMemo } from "react"
import type { Component, FederatedSplit, Split, TrainingTask } from "../../api/types"
import { useTheme } from "../../app/theme"
import { configDiagnostics } from "./config-lint"
import { configCompletion } from "./yaml-completion"
import { configHover } from "./yaml-hover"

/**
 * The YAML view of the unified configuration card: the CodeMirror editor with
 * completion, inline lint and hover documentation built from the component
 * catalog.
 */
export function YamlPane({
  value,
  onChange,
  components,
  tasks,
  datasetNames,
  splits = [],
  federatedSplits = [],
  devices = [],
  height,
  minHeight,
  ariaLabel,
  onCursorChange,
  onViewReady,
}: {
  value: string
  onChange: (value: string) => void
  components: Component[]
  tasks: TrainingTask[]
  datasetNames: string[]
  splits?: Array<Pick<Split, "id" | "version" | "name">>
  federatedSplits?: Array<Pick<FederatedSplit, "id" | "name">>
  devices?: string[]
  height?: string
  minHeight?: string
  ariaLabel: string
  onCursorChange?: (position: number) => void
  onViewReady?: (view: EditorView) => void
}) {
  const { colorMode } = useTheme()
  const basicSetup = useMemo(() => ({ lineNumbers: true, highlightActiveLine: true }), [])
  const extensions = useMemo(
    () => [
      EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
      configCompletion({ components, tasks, datasetNames, splits, federatedSplits, devices }),
      linter((view) =>
        configDiagnostics(view.state.doc.toString(), { components, tasks }).map((item) => ({
          ...item,
          source: "配置检查",
        })),
      ),
      configHover(components),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          onCursorChange?.(update.state.selection.main.head)
        }
      }),
    ],
    [ariaLabel, components, tasks, datasetNames, splits, federatedSplits, devices, onCursorChange],
  )
  const codeMirrorExtensions = useMemo(() => [yaml(), ...extensions], [extensions])
  return (
    <div className="code-editor">
      <CodeMirror
        aria-label={ariaLabel}
        basicSetup={basicSetup}
        extensions={codeMirrorExtensions}
        height={height}
        maxHeight={height}
        minHeight={minHeight}
        onChange={onChange}
        onCreateEditor={(view) => {
          onViewReady?.(view)
          onCursorChange?.(view.state.selection.main.head)
        }}
        theme={colorMode === "night" ? githubDark : githubLight}
        value={value}
      />
    </div>
  )
}
