import type { CompletionCatalog } from "./completion"
import type { EditorDiagnostic } from "./diagnostics"
import {
  type AdapterCodeAction,
  type AdapterCompletionItem,
  completionItemsAt,
  type EditorDocument,
  quickFixForDiagnostic,
} from "./editor-adapters"
import { insertParamStub } from "./transactions"
import { cursorContext, findPathEntry } from "./yaml-context"

/**
 * Discovery list for the panel beside the editor.  It is a projection of the
 * completion adapter: the same items the popup would show at the cursor, plus
 * the quick fix the lightbulb already offers for this component.  No provider
 * knowledge is added here.
 */

export type CandidateItem = {
  key: string
  label: string
  /** One short line: declaration type/default plus the first description sentence. */
  detail: string
  required: boolean
  item: AdapterCompletionItem
}

export type CandidateFix = {
  title: string
  action: AdapterCodeAction
  names: string[]
  /** Component or task path the quick fix inserts into. */
  path: Array<string | number>
}

export type CursorCandidates = {
  offset: number
  path: Array<string | number>
  items: CandidateItem[]
  fix: CandidateFix | null
}

export type CandidateControls = {
  /** Apply exactly what accepting this completion item applies. */
  accept: (item: AdapterCompletionItem) => void
  /** Run the same action the lightbulb quick fix runs. */
  applyFix: (action: AdapterCodeAction) => void
}

const kindLabels: Record<AdapterCompletionItem["kind"], string> = {
  scope: "配置域",
  type: "组件类型",
  task: "任务类型",
  param: "参数",
  value: "可选值",
  key: "字段",
}

function firstSentence(text: string): string {
  return text.split(/[。\n]/)[0]?.trim() ?? ""
}

function startsWithPath(path: Array<string | number>, prefix: Array<string | number>): boolean {
  if (path.length < prefix.length) return false
  return prefix.every((part, index) => path[index] === part)
}

function detailText(item: AdapterCompletionItem): string {
  let detail = item.detail?.trim() ?? ""
  // The list already badges required items; a detail that only repeats 必填 says nothing.
  if (item.required) detail = detail.replace(/^必填\s*(?:·\s*)?/, "").trim()
  const description =
    item.kind === "task" || item.kind === "scope" || item.kind === "type"
      ? (item.summary?.trim() ?? "")
      : item.summary?.trim() || firstSentence(item.documentation ?? "")
  if (!description || description === detail) {
    return detail || description || kindLabels[item.kind]
  }
  // "7 项必填" plus "必填构造参数：…" says 必填 twice on one short line.
  if (!detail || (detail.includes("必填") && description.startsWith("必填"))) {
    return detail || description
  }
  return `${detail} · ${description}`
}

function componentFix(
  text: string,
  path: Array<string | number>,
  diagnostics: EditorDiagnostic[],
): CandidateFix | null {
  const diagnostic = diagnostics.find((item) => {
    const fix = item.fix
    return fix?.kind === "insertParams" && fix.names.length > 0 && startsWithPath(path, fix.path)
  })
  if (!diagnostic) return null
  const action = quickFixForDiagnostic(text, diagnostic)
  if (!action || diagnostic.fix?.kind !== "insertParams") return null
  return {
    title: action.title,
    action,
    names: diagnostic.fix.names,
    path: diagnostic.fix.path,
  }
}

/** A missing required key as a one-key insertion, matching the quick fix. */
function missingKeyItem(
  document: EditorDocument,
  catalog: CompletionCatalog,
  path: Array<string | number>,
  name: string,
  offset: number,
): CandidateItem | null {
  const edits = insertParamStub(document.text, path, name)
  if (edits.length === 0) return null
  const params = findPathEntry(document.text, [...path, "params"])
  let detail = "必填项；只插入键名"
  if (params) {
    // Reuse the parameter declaration (type/default/description) the popup
    // would show for this key; only the insertion target differs.
    const list = completionItemsAt(document, params.token.keyStart, catalog)
    const declaration = list?.items.find((item) => item.label === name)
    if (declaration) detail = detailText(declaration)
  }
  return {
    key: `required:${name}`,
    label: name,
    detail,
    required: true,
    item: {
      label: name,
      kind: "param",
      detail,
      required: true,
      insertText: "",
      range: { from: offset, to: offset },
      secondaryEdits: edits,
      sortText: `0000-${name}`,
    },
  }
}

/**
 * Candidates at a cursor offset, unfiltered by the typed prefix (the panel is
 * for discovery).  Required keys come first and carry their declaration
 * marker; a component quick fix is returned alongside the list.  Outside the
 * params key, missing required keys are offered as safe single-key insertions
 * (the same transaction the quick fix uses).
 */
export function candidatesAt(
  document: EditorDocument,
  offset: number,
  catalog: CompletionCatalog,
  diagnostics: EditorDiagnostic[] = [],
): CursorCandidates {
  const context = cursorContext(document.text, offset)
  const fix = componentFix(document.text, context.path, diagnostics)
  const list = completionItemsAt(document, offset, catalog)
  const completionItems = (list?.items ?? []).map((item, index) => ({
    key: `${item.kind}:${item.label}:${index}`,
    label: item.label,
    detail: detailText(item),
    required: item.required === true,
    item,
  }))
  const offered = new Set(completionItems.map((item) => item.label))
  const missingItems = (fix?.names ?? [])
    .filter((name) => !offered.has(name))
    .map((name) => missingKeyItem(document, catalog, fix?.path ?? context.path, name, offset))
    .filter((item): item is CandidateItem => item !== null)
  const items = [...missingItems, ...completionItems]
  const ordered = items.some((item) => item.required)
    ? [...items.filter((item) => item.required), ...items.filter((item) => !item.required)]
    : items
  return { offset, path: context.path, items: ordered, fix }
}
