import { linter } from "@codemirror/lint"
import { useMemo } from "react"
import type { Component, TrainingTask } from "../../api/types"
import { CodeEditor } from "../../components/code-editor"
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
  height,
  minHeight,
  ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  components: Component[]
  tasks: TrainingTask[]
  datasetNames: string[]
  height?: string
  minHeight?: string
  ariaLabel: string
}) {
  const extensions = useMemo(
    () => [
      configCompletion({ components, tasks, datasetNames }),
      linter((view) =>
        configDiagnostics(view.state.doc.toString(), { components }).map((item) => ({
          ...item,
          source: "配置检查",
        })),
      ),
      configHover(components),
    ],
    [components, tasks, datasetNames],
  )
  return (
    <CodeEditor
      value={value}
      onChange={onChange}
      language="yaml"
      extensions={extensions}
      height={height}
      minHeight={minHeight}
      ariaLabel={ariaLabel}
    />
  )
}
