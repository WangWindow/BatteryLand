import { describeField } from "./fields"
import { monaco } from "./monaco"
import { type Hints, properties, valuesFor } from "./suggestions"
import { fieldsIn, type Token } from "./yamlFields"

export type { Hints }
export type EditorTarget = { line: number; column: number } | { field: string; suggest?: boolean }

export function locate(editor: monaco.editor.IStandaloneCodeEditor, target: EditorTarget) {
  const model = editor.getModel()
  if (!model) return
  const point = "field" in target ? fieldsIn(model.getValue()).entries.get(target.field) : target
  if (!point) return
  const position = model.validatePosition({
    lineNumber: point.line,
    column: "start" in point ? point.start : point.column,
  })
  editor.setPosition(position)
  editor.revealPositionInCenterIfOutsideViewport(position)
  editor.focus()
  if ("suggest" in target && target.suggest) editor.trigger("batteryland", "editor.action.triggerSuggest", {})
}

function propertyItems(model: monaco.editor.ITextModel, position: monaco.Position, hints: Hints, existing?: Token) {
  const { lineNumber, column } = position
  const line = model.getLineContent(lineNumber)
  const prefix = line.slice(0, column - 1)
  const match = /^( *(?:- +)?)[\w-]*$/.exec(prefix)
  if (!match && !existing) return []
  const indent = existing?.indent ?? match?.[1]?.length ?? 0
  const end = existing?.keyEnd ?? indent + (line.slice(indent).match(/^[\w-]*/)?.[0].length ?? 0) + 1
  // Complete an unfinished key in a temporary document so YAML determines the parent and sequence index.
  let text = model.getValue()
  if (!existing) {
    const start = model.getOffsetAt({ lineNumber, column: indent + 1 })
    text = `${text.slice(0, start)}__key__: ${text.slice(start + end - indent - 1)}`
  }
  const fields = fieldsIn(text)
  const token = existing ?? fields.at(lineNumber, indent + 1)
  if (!token) return []
  const parent = token.path.split(".").slice(0, -1).join(".")
  return properties(parent, fields.entries, hints.registry, existing?.key).map(
    ({ key, value, detail, description, required }) => ({
      label: key,
      kind: monaco.languages.CompletionItemKind.Property,
      detail,
      documentation: detail !== description ? description : undefined,
      sortText: `${required ? 0 : 1}${key}`,
      insertText: existing ? key : `${key}:${value?.startsWith("\n") ? "" : " "}${value ?? ""}`,
      range: new monaco.Range(lineNumber, indent + 1, lineNumber, end),
    }),
  )
}

function completions(model: monaco.editor.ITextModel, position: monaco.Position, hints: Hints) {
  const { lineNumber, column } = position
  const line = model.getLineContent(lineNumber)
  const fields = fieldsIn(model.getValue())
  const token = fields.at(lineNumber, column)
  if (!token || column <= token.keyEnd) return propertyItems(model, position, hints, token)
  if (column < token.start || column > token.end || line[token.start - 1] === "#") return []
  const range = new monaco.Range(lineNumber, token.start, lineNumber, token.end)
  return Array.from(valuesFor(token.path, fields.entries, hints), ([value, detail]) => ({
    label: value,
    kind: value.startsWith('"@')
      ? monaco.languages.CompletionItemKind.Reference
      : monaco.languages.CompletionItemKind.Value,
    filterText: value.startsWith('"@') ? `${value} ${value.slice(1, -1)}` : value,
    insertText: line[token.start - 2] === ":" ? ` ${value}` : value,
    detail,
    range,
  }))
}

export function registerHints(model: monaco.editor.ITextModel, get: () => Hints | undefined) {
  const hover = monaco.languages.registerHoverProvider("yaml", {
    provideHover(current, position) {
      if (model !== current) return
      const fields = fieldsIn(model.getValue())
      const token = fields.at(position.lineNumber, position.column)
      if (!token || position.column > token.end) return
      const { label, description, range } = describeField(token.path, fields.entries, get()?.registry)
      return { contents: [{ value: [`\`${label}\``, description, range].filter(Boolean).join("  \n") }] }
    },
  })
  const completion = monaco.languages.registerCompletionItemProvider("yaml", {
    triggerCharacters: [" ", "@"],
    provideCompletionItems(current, position) {
      const hints = get()
      return { suggestions: hints && current === model ? completions(current, position, hints) : [] }
    },
  })
  return () => {
    hover.dispose()
    completion.dispose()
  }
}
