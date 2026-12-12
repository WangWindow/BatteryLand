import type { Split } from "../../api/types"
import { findPathEntry, lineToken } from "./yaml-context"

/**
 * Small, range-based edits over the raw YAML text.  Callers dispatch these as
 * CodeMirror changes; the document is never parsed and re-serialised.
 */

export type TextEdit = {
  from: number
  to: number
  insert: string
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((left, right) => right.from - left.from || right.to - left.to)
  let result = text
  let previousFrom = Number.POSITIVE_INFINITY
  for (const edit of sorted) {
    if (edit.to > previousFrom) throw new Error("Overlapping YAML edits")
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to)
    previousFrom = edit.from
  }
  return result
}

export function yamlScalar(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  const string = String(value)
  if (string === "") return '""'
  if (/^[A-Za-z0-9_./@-]+$/.test(string) && !/^(true|false|null|yes|no|on|off|~)$/i.test(string)) {
    return string
  }
  return JSON.stringify(string)
}

function previousCharacter(text: string, position: number): string {
  return position > 0 ? (text[position - 1] ?? "") : ""
}

function scalarEdit(text: string, token: { valueStart: number; valueEnd: number }, value: unknown): TextEdit {
  const insert = yamlScalar(value)
  const needsSpace =
    insert !== "" && token.valueStart === token.valueEnd && text[token.valueStart - 1] === ":"
  return { from: token.valueStart, to: token.valueEnd, insert: needsSpace ? ` ${insert}` : insert }
}

function insertChildLines(
  text: string,
  parentPath: Array<string | number>,
  lines: string[],
): TextEdit | null {
  if (lines.length === 0) return null
  if (parentPath.length === 0) {
    const position = text.length
    const leading = position > 0 && previousCharacter(text, position) !== "\n" ? "\n" : ""
    return { from: position, to: position, insert: `${leading}${lines.join("\n")}\n` }
  }
  const parent = findPathEntry(text, parentPath)
  if (!parent) return null
  const indent = parent.token.indent + (parent.token.list ? 2 : 0) + 2
  const body = lines.map((line) => `${" ".repeat(indent)}${line}`).join("\n")
  const position = parent.blockEnd
  const leading = previousCharacter(text, position) !== "\n" ? "\n" : ""
  return { from: position, to: position, insert: `${leading}${body}\n` }
}

/** Replace a scalar value or create the missing key path. */
export function setScalarAtPath(text: string, path: Array<string | number>, value: unknown): TextEdit[] {
  const entry = findPathEntry(text, path)
  if (entry) return [scalarEdit(text, entry.token, value)]
  const key = String(path.at(-1))
  for (let length = path.length - 1; length >= 0; length -= 1) {
    const prefix = path.slice(0, length)
    const suffix = path.slice(length)
    if (length === 0 || findPathEntry(text, prefix)) {
      const lines = suffix.map((segment, index) => {
        const pad = "  ".repeat(index)
        return index === suffix.length - 1
          ? `${pad}${String(segment)}: ${yamlScalar(value)}`
          : `${pad}${String(segment)}:`
      })
      if (lines.length === 0) return []
      const edit = insertChildLines(text, prefix, lines)
      return edit ? [edit] : []
    }
  }
  return [{ from: text.length, to: text.length, insert: `\n${key}: ${yamlScalar(value)}\n` }]
}

function removeEntry(text: string, path: Array<string | number>): TextEdit | null {
  const entry = findPathEntry(text, path)
  if (!entry) return null
  return { from: entry.keyLine, to: entry.blockEnd, insert: "" }
}

export type SplitBinding = {
  split: Pick<Split, "id" | "name" | "version">
  /** When false the version field is left untouched (deep links may not know it yet). */
  version?: number | null
}

export type BindingEdits = {
  edits: TextEdit[]
  /** The edit removes an existing federated split binding. */
  replacesFederated: boolean
  /** The edit updates an existing datafactory.params.dataset scalar. */
  setsDataset: boolean
}

function insertMappingBlock(
  text: string,
  parentPath: Array<string | number>,
  key: string,
  entries: string[],
): TextEdit | null {
  const lines = [`${key}:`, ...entries.map((entry) => `  ${entry}`)]
  return insertChildLines(text, parentPath, lines)
}

/** Write split id/version, plus an existing datafactory.params.dataset only. */
export function bindSplit(text: string, binding: SplitBinding): BindingEdits {
  const edits: TextEdit[] = []
  const federated = removeEntry(text, ["batteryland", "federated_split"])
  if (federated) edits.push(federated)
  const version = binding.version === undefined ? binding.split.version : binding.version
  const splitEntry = findPathEntry(text, ["batteryland", "split"])
  if (splitEntry && splitEntry.token.value.trim() !== "") {
    // A scalar split value is replaced with a small flow mapping; the rest of
    // the document, including comments, is untouched.
    edits.push({
      from: splitEntry.token.valueStart,
      to: splitEntry.token.valueEnd,
      insert: `{ id: ${yamlScalar(binding.split.id)}, version: ${yamlScalar(version ?? binding.split.version)} }`,
    })
  } else if (splitEntry) {
    const idEntry = findPathEntry(text, ["batteryland", "split", "id"])
    const versionEntry = findPathEntry(text, ["batteryland", "split", "version"])
    if (idEntry) edits.push(scalarEdit(text, idEntry.token, binding.split.id))
    if (versionEntry && version !== null && version !== undefined) {
      edits.push(scalarEdit(text, versionEntry.token, version))
    }
    const missing: string[] = []
    if (!idEntry) missing.push(`id: ${yamlScalar(binding.split.id)}`)
    if (!versionEntry && version !== null && version !== undefined) {
      missing.push(`version: ${yamlScalar(version)}`)
    }
    if (missing.length > 0) {
      const indent = splitEntry.token.indent + 2
      edits.push({
        from: splitEntry.blockEnd,
        to: splitEntry.blockEnd,
        insert: missing.map((line) => `${" ".repeat(indent)}${line}\n`).join(""),
      })
    }
  } else {
    const block = insertMappingBlock(text, ["batteryland"], "split", [
      `id: ${yamlScalar(binding.split.id)}`,
      ...(version !== null && version !== undefined ? [`version: ${yamlScalar(version)}`] : []),
    ])
    if (block) {
      edits.push(block)
    } else {
      edits.push({
        from: text.length,
        to: text.length,
        insert: `\nbatteryland:\n  split:\n    id: ${yamlScalar(binding.split.id)}\n${
          version !== null && version !== undefined ? `    version: ${yamlScalar(version)}\n` : ""
        }`,
      })
    }
  }
  const datasetPath = ["datafactory", "params", "dataset"]
  let dataset = findPathEntry(text, datasetPath)
  if (!dataset) {
    const listDataset = findPathEntry(text, ["datafactory", 0, "params", "dataset"])
    if (listDataset) dataset = listDataset
  }
  if (dataset) edits.push(scalarEdit(text, dataset.token, binding.split.name))
  return { edits, replacesFederated: Boolean(federated), setsDataset: Boolean(dataset) }
}

/** Insert missing batteryland.federated keys with empty values; never a value. */
export function insertFederatedSettings(text: string, names: string[]): TextEdit[] {
  if (names.length === 0) return []
  const block = findPathEntry(text, ["batteryland", "federated"])
  if (block) {
    const missing = names.filter((name) => !findPathEntry(text, ["batteryland", "federated", name]))
    if (missing.length === 0) return []
    const indent = block.token.indent + 2
    return [
      {
        from: block.blockEnd,
        to: block.blockEnd,
        insert: missing.map((name) => `${" ".repeat(indent)}${name}:\n`).join(""),
      },
    ]
  }
  const batteryland = findPathEntry(text, ["batteryland"])
  if (!batteryland) {
    const lines = ["batteryland:", "  federated:", ...names.map((name) => `    ${name}:`)]
    const leading = previousCharacter(text, text.length) !== "\n" ? "\n" : ""
    return [{ from: text.length, to: text.length, insert: `${leading}${lines.join("\n")}\n` }]
  }
  const edit = insertChildLines(text, ["batteryland"], ["federated:", ...names.map((name) => `  ${name}:`)])
  return edit ? [edit] : []
}

/** Write only batteryland.checkpoint. */
export function bindCheckpoint(text: string, id: string): TextEdit[] {
  return setScalarAtPath(text, ["batteryland", "checkpoint"], id)
}

/** Write only task.type. */
export function setTaskType(text: string, type: string): TextEdit[] {
  return setScalarAtPath(text, ["task", "type"], type)
}

function componentIndent(
  text: string,
  path: Array<string | number>,
): { indent: number; position: number } | null {
  const typePath = [...path, "type"]
  const typeEntry = findPathEntry(text, typePath)
  if (!typeEntry) return null
  if (typeof path.at(-1) === "number") {
    const lineStart = text.lastIndexOf("\n", Math.max(0, typeEntry.keyLine - 1)) + 1
    const token = lineToken(text, lineStart)
    if (!token.list) return null
    return { indent: token.indent + 2, position: typeEntry.blockEnd }
  }
  return { indent: typeEntry.token.indent, position: typeEntry.blockEnd }
}

export type RequiredParamTarget = {
  /** Component path in the document, e.g. ["model"] or ["optimizers", 0]; ["task"] for task params. */
  path: Array<string | number>
  names: string[]
}

/** Insert stubs for required parameters into the component/task params mapping. */
export function insertRequiredParams(text: string, target: RequiredParamTarget): TextEdit[] {
  const paramsPath = [...target.path, "params"]
  const paramsEntry = findPathEntry(text, paramsPath)
  if (paramsEntry) {
    const indent = paramsEntry.token.indent + 2
    return [
      {
        from: paramsEntry.blockEnd,
        to: paramsEntry.blockEnd,
        insert: `${target.names.map((name) => `${" ".repeat(indent)}${name}:\n`).join("")}`,
      },
    ]
  }
  const component = componentIndent(text, target.path)
  if (!component) return []
  const indent = component.indent
  const paramsIndent = indent + 2
  const lines = [
    `${" ".repeat(indent)}params:`,
    ...target.names.map((name) => `${" ".repeat(paramsIndent)}${name}:`),
  ]
  const leading = previousCharacter(text, component.position) !== "\n" ? "\n" : ""
  return [
    {
      from: component.position,
      to: component.position,
      insert: `${leading}${lines.join("\n")}\n`,
    },
  ]
}

/** Insert one parameter key under an existing/new params mapping. */
export function insertParamStub(text: string, path: Array<string | number>, name: string): TextEdit[] {
  const paramsEntry = findPathEntry(text, [...path, "params"])
  if (paramsEntry) {
    const indent = paramsEntry.token.indent + 2
    return [
      {
        from: paramsEntry.blockEnd,
        to: paramsEntry.blockEnd,
        insert: `${" ".repeat(indent)}${name}:\n`,
      },
    ]
  }
  return insertRequiredParams(text, { path, names: [name] })
}

/** Insert a new scope key with an empty type value at the cursor. */
export function insertScope(scope: string, indent: number): string {
  const pad = " ".repeat(indent)
  return `${scope}:\n${pad}  type: `
}
