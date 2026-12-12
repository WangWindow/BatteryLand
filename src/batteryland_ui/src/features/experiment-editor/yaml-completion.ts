import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"
import { yamlLanguage } from "@codemirror/lang-yaml"
import type { EditorView } from "@codemirror/view"
import { type CompletionCatalog, type CompletionOption, completionAt } from "./completion"
import { insertScope } from "./transactions"

/** CodeMirror wrapper around the schema-backed completion engine. */
export function configCompletion(
  catalog: CompletionCatalog,
  onAction?: (action: NonNullable<CompletionOption["action"]>) => void,
) {
  return yamlLanguage.data.of({
    autocomplete: (context: CompletionContext): CompletionResult | null => {
      const text = context.state.doc.toString()
      const result = completionAt(text, context.pos, catalog)
      if (!result || result.options.length === 0) return null
      const options: Completion[] = result.options.map((option) => ({
        label: option.label,
        detail: option.detail,
        info: option.info,
        type: cmKind[option.kind],
        boost: option.boost,
        apply: (view: EditorView) => applyOption(view, option, result, onAction),
      }))
      return {
        from: result.from,
        options,
        validFor: /^[A-Za-z0-9_@./:-]*$/,
      }
    },
  })
}

function applyOption(
  view: EditorView,
  option: CompletionOption,
  result: { from: number; to: number; options: CompletionOption[] },
  onAction?: (action: NonNullable<CompletionOption["action"]>) => void,
): void {
  if (option.action) {
    onAction?.(option.action)
    return
  }
  if (option.kind === "scope") {
    const lineStart = view.state.doc.lineAt(result.from).from
    const indent = result.from - lineStart
    const text = insertScope(option.label, indent)
    view.dispatch({
      changes: { from: result.from, to: result.to, insert: text },
      selection: { anchor: result.from + text.length },
    })
    return
  }
  const text = view.state.doc.toString()
  const separator = result.from === result.to && text[result.from - 1] === ":" ? " " : ""
  const insert = `${separator}${option.insert ?? option.label}`
  view.dispatch({
    changes: { from: result.from, to: result.to, insert },
    selection: { anchor: result.from + insert.length },
  })
}

const cmKind: Record<CompletionOption["kind"], Completion["type"]> = {
  scope: "namespace",
  type: "class",
  task: "class",
  param: "property",
  key: "property",
  value: "enum",
}
