import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"
import { yamlLanguage } from "@codemirror/lang-yaml"
import { type CompletionCatalog, type CompletionKind, matchCompletion } from "./completion-items"

/** CodeMirror wrapper around the pure completion engine. */
export function configCompletion(catalog: CompletionCatalog) {
  return yamlLanguage.data.of({
    autocomplete: (context: CompletionContext): CompletionResult | null => {
      const before = context.state.doc.sliceString(0, context.pos)
      const match = matchCompletion(before, catalog)
      if (!match || match.options.length === 0) return null
      const options: Completion[] = match.options.map((option) => ({
        label: option.label,
        detail: option.detail,
        info: option.info,
        type: cmKind[option.kind],
        boost: option.boost,
      }))
      return {
        from: context.pos - match.prefixLength,
        options,
        validFor: /^[A-Za-z0-9_@.-]*$/,
      }
    },
  })
}

const cmKind: Record<CompletionKind, Completion["type"]> = {
  scope: "namespace",
  type: "class",
  task: "class",
  param: "property",
  key: "property",
  value: "enum",
  reference: "variable",
}
