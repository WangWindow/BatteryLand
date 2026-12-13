import type { CompletionCatalog, CompletionOption } from "./completion"
import { completionAt } from "./completion"
import type { EditorDiagnostic } from "./diagnostics"
import type { HoverCatalog } from "./hover"
import { hoverAt } from "./hover"
import {
  bindCheckpoint,
  bindSplit,
  insertFederatedSettings,
  insertRequiredParams,
  insertScope,
  setScalarAtPath,
  type TextEdit,
} from "./transactions"

/**
 * Monaco-free adapters over the schema-backed pure logic.  Monaco cannot run
 * under jsdom, so every provider computes a small plain-data description here
 * and the pane only translates it into Monaco API calls.
 */

export type DocPosition = { lineNumber: number; column: number }

/** The subset of an editor model the adapters need (Monaco uses 1-based positions). */
export type EditorDocument = {
  text: string
  positionToOffset(position: DocPosition): number
  offsetToPosition(offset: number): DocPosition
}

export type DocRange = { from: number; to: number }
export type PositionRange = { start: DocPosition; end: DocPosition }

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

/** A plain document implementation, used by tests and by the adapters. */
export function createTextDocument(text: string): EditorDocument {
  const lineStarts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") lineStarts.push(index + 1)
  }

  function offsetToPosition(offset: number): DocPosition {
    const safe = clamp(Math.trunc(offset), 0, text.length)
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (lineStarts[middle] <= safe) low = middle
      else high = middle - 1
    }
    return { lineNumber: low + 1, column: safe - lineStarts[low] + 1 }
  }

  function positionToOffset(position: DocPosition): number {
    const lineNumber = clamp(Math.trunc(position.lineNumber) || 1, 1, lineStarts.length)
    const lineStart = lineStarts[lineNumber - 1]
    const lineEnd = lineNumber < lineStarts.length ? lineStarts[lineNumber] - 1 : text.length
    const column = clamp(Math.trunc(position.column) || 1, 1, lineEnd - lineStart + 1)
    return lineStart + column - 1
  }

  return { text, positionToOffset, offsetToPosition }
}

export function toPositionRange(document: EditorDocument, range: DocRange): PositionRange {
  return {
    start: document.offsetToPosition(range.from),
    end: document.offsetToPosition(range.to),
  }
}

function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1
}

function lineBoundsAt(text: string, offset: number): DocRange {
  const safe = clamp(offset, 0, text.length)
  const from = lineStartAt(text, safe)
  const next = text.indexOf("\n", safe)
  return { from, to: next < 0 ? text.length : next }
}

function insertionText(text: string, range: DocRange, option: CompletionOption): string {
  if (option.kind === "scope") {
    return insertScope(option.label, Math.max(0, range.from - lineStartAt(text, range.from)))
  }
  const insert = option.insert ?? option.label
  // `type:` followed by an empty value needs the separating space; a value the
  // author already spaced (`type: `) is replaced as-is.
  const separator = range.from === range.to && text[range.from - 1] === ":" ? " " : ""
  return `${separator}${insert}`
}

export type AdapterCompletionItem = {
  label: string
  kind: CompletionOption["kind"]
  detail?: string
  documentation?: string
  /** Compact first-sentence description for the candidates panel. */
  summary?: string
  /** The declaration marks this key as required. */
  required?: boolean
  /** Exact text replacing `range`; empty when accepting only runs a follow-up. */
  insertText: string
  range: DocRange
  /** Additional exact edits applied after acceptance (several ranges). */
  secondaryEdits?: TextEdit[]
  /** External action such as a whole-binding confirmation. */
  action?: NonNullable<CompletionOption["action"]>
  sortText: string
}

export type AdapterCompletionList = { items: AdapterCompletionItem[] }

/**
 * Completion candidates at an offset.  Split and checkpoint bindings keep the
 * selected label out of the document: their follow-up edits write only the
 * declared fields (id/version, an existing dataset scalar, checkpoint).
 */
export function completionItemsAt(
  document: EditorDocument,
  offset: number,
  catalog: CompletionCatalog,
): AdapterCompletionList | null {
  const text = document.text
  const result = completionAt(text, offset, catalog)
  if (!result || result.options.length === 0) return null
  const items = result.options.map((option, index): AdapterCompletionItem => {
    const base = {
      label: option.label,
      kind: option.kind,
      detail: option.detail,
      documentation: option.info,
      summary: option.summary,
      required: option.required,
      sortText: String(index).padStart(4, "0"),
    }
    if (option.action?.kind === "bindSplit") {
      const binding = bindSplit(text, {
        split: option.action.split,
        version: option.action.split.version,
      })
      if (binding.replacesFederated) {
        // Removing a legacy federated binding needs the explicit confirmation.
        return {
          ...base,
          insertText: "",
          range: { from: offset, to: offset },
          action: option.action,
        }
      }
      return {
        ...base,
        insertText: "",
        range: { from: offset, to: offset },
        secondaryEdits: binding.edits,
      }
    }
    if (option.action?.kind === "bindCheckpoint") {
      return {
        ...base,
        insertText: "",
        range: { from: offset, to: offset },
        secondaryEdits: bindCheckpoint(text, option.action.checkpoint.id),
      }
    }
    const range = { from: result.from, to: result.to }
    return {
      ...base,
      insertText: insertionText(text, range, option),
      range,
    }
  })
  return { items }
}

/**
 * The edits an accepted completion item applies.  A plain item replaces its
 * range with the insert text; a follow-up item has exact multi-range edits.  A
 * binding that removes a legacy federated split has no edits: it asks for the
 * confirmation dialog first, exactly like the completion popup.
 */
export function completionItemEdits(item: AdapterCompletionItem): TextEdit[] {
  if (item.action) return []
  if (item.secondaryEdits?.length) return item.secondaryEdits
  return [{ from: item.range.from, to: item.range.to, insert: item.insertText }]
}

export type AdapterHover = {
  range: PositionRange
  /** Markdown shown in Monaco's hover widget. */
  contents: string
}

/** Escapes the few characters that would change meaning in a markdown block. */
export function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_[\]{}<>])/g, "\\$1")
}

export function hoverMarkdown(title: string, body: string): string {
  const heading = title.trim() ? `**${escapeMarkdown(title.trim())}**` : ""
  const lines = body
    .split("\n")
    .map((line) => escapeMarkdown(line))
    .join("  \n")
  return [heading, lines].filter((part) => part.trim().length > 0).join("\n\n")
}

export function hoverContentAt(
  document: EditorDocument,
  offset: number,
  catalog: HoverCatalog,
): AdapterHover | null {
  const info = hoverAt(document.text, offset, catalog)
  if (!info) return null
  return {
    range: toPositionRange(document, { from: info.from, to: info.to }),
    contents: hoverMarkdown(info.title, info.body),
  }
}

export type AdapterMarker = {
  range: PositionRange
  severity: "error" | "warning"
  message: string
  source: string
}

/** Local diagnostics as marker data, including the explanation below the message. */
export function markersForDiagnostics(
  document: EditorDocument,
  diagnostics: EditorDiagnostic[],
): AdapterMarker[] {
  return diagnostics.map((diagnostic) => ({
    range: toPositionRange(document, { from: diagnostic.from, to: diagnostic.to }),
    severity: diagnostic.severity,
    message: diagnostic.detail ? `${diagnostic.message}\n${diagnostic.detail}` : diagnostic.message,
    source: "配置检查",
  }))
}

export type AdapterCodeAction = {
  title: string
  edits: TextEdit[]
  focusPath?: Array<string | number>
  complete?: boolean
  requestAsset?: "checkpoint"
}

function fixTitle(diagnostic: EditorDiagnostic): string {
  const fix = diagnostic.fix
  if (!fix) return ""
  switch (fix.kind) {
    case "insertParams":
      return `插入 ${fix.names.length} 个必填项`
    case "insertFederated":
      return `插入 ${fix.names.length} 个设置项`
    case "taskType":
      return "选择任务类型"
    case "checkpoint":
      return "选择源权重"
    case "split":
      return "选择数据划分"
  }
}

/** The exact edits of one quick fix; values are never invented. */
export function quickFixForDiagnostic(text: string, diagnostic: EditorDiagnostic): AdapterCodeAction | null {
  const fix = diagnostic.fix
  if (!fix) return null
  switch (fix.kind) {
    case "insertParams":
      return { title: fixTitle(diagnostic), edits: insertRequiredParams(text, fix) }
    case "insertFederated":
      return {
        title: fixTitle(diagnostic),
        edits: insertFederatedSettings(text, fix.names),
        focusPath: ["batteryland", "federated", fix.names[0]],
        complete: true,
      }
    case "taskType":
      return {
        title: fixTitle(diagnostic),
        edits: [],
        focusPath: ["task", "type"],
        complete: true,
      }
    case "checkpoint":
      return {
        title: fixTitle(diagnostic),
        edits: setScalarAtPath(text, ["batteryland", "checkpoint"], null),
        focusPath: ["batteryland", "checkpoint"],
        complete: true,
        requestAsset: "checkpoint",
      }
    case "split":
      return {
        title: fixTitle(diagnostic),
        edits: setScalarAtPath(text, ["batteryland", "split"], null),
        focusPath: ["batteryland", "split"],
        complete: true,
      }
  }
}

/**
 * Quick fixes for the diagnostics on the cursor line.  Monaco asks for code
 * actions at a cursor or selection, so the line is the useful scope.
 */
export function quickFixesAt(
  document: EditorDocument,
  offset: number,
  diagnostics: EditorDiagnostic[],
): AdapterCodeAction[] {
  const { from, to } = lineBoundsAt(document.text, offset)
  return diagnostics.flatMap((diagnostic) => {
    if (!diagnostic.fix) return []
    if (diagnostic.from > to || diagnostic.to < from) return []
    const action = quickFixForDiagnostic(document.text, diagnostic)
    return action ? [action] : []
  })
}
