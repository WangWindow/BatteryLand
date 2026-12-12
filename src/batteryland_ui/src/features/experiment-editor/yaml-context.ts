/**
 * Line-aware YAML cursor helpers for the editor.  Everything here works on the
 * raw text (no re-serialisation), so completion ranges and quick fixes can be
 * applied as CodeMirror transactions without touching comments or formatting.
 */

export type LineToken = {
  lineStart: number
  lineEnd: number
  indent: number
  list: boolean
  /** First character of the key (or of the typed partial key / list marker content). */
  bodyStart: number
  key: string | null
  keyStart: number
  keyEnd: number
  /** Range of the scalar after `key:`; empty values have from === to. */
  valueStart: number
  valueEnd: number
  /** Raw scalar text, quotes included; empty for key-only lines. */
  value: string
}

type StackEntry = {
  indent: number
  path: Array<string | number>
  /** Next list item index for sequence containers. */
  nextIndex: number
}

function lineBounds(text: string, lineStart: number): { lineEnd: number } {
  const breakIndex = text.indexOf("\n", lineStart)
  return { lineEnd: breakIndex < 0 ? text.length : breakIndex }
}

function trimmedScalarEnd(text: string, from: number, lineEnd: number): number {
  let quote: "'" | '"' | null = null
  let end = lineEnd
  for (let index = from; index < lineEnd; index += 1) {
    const character = text[index]
    if (quote) {
      if (character === quote && text[index - 1] !== "\\") quote = null
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      continue
    }
    if (character === "#" && (index === from || /\s/.test(text[index - 1] ?? ""))) {
      end = index
      break
    }
  }
  while (end > from && /\s/.test(text[end - 1] ?? "")) end -= 1
  return end
}

/** Parse one line into its key/value ranges. */
export function lineToken(text: string, lineStart: number): LineToken {
  const { lineEnd } = lineBounds(text, lineStart)
  const line = text.slice(lineStart, lineEnd)
  const indent = line.length - line.trimStart().length
  const trimmed = line.slice(indent)
  const list = trimmed.startsWith("- ") || trimmed === "-"
  const bodyStart = lineStart + indent + (list ? 2 : 0)
  const body = text.slice(bodyStart, lineEnd)
  const match = /^([^:#\s][^:]*?):(?:[ \t]|$)/.exec(body)
  if (!match) {
    return {
      lineStart,
      lineEnd,
      indent,
      list,
      bodyStart,
      key: null,
      keyStart: bodyStart,
      keyEnd: bodyStart,
      valueStart: bodyStart,
      valueEnd: bodyStart,
      value: "",
    }
  }
  const key = match[1]
  const keyStart = bodyStart
  const keyEnd = bodyStart + key.length
  const colon = bodyStart + match[0].length - 1
  let valueStart = colon + 1
  while (valueStart < lineEnd && (text[valueStart] === " " || text[valueStart] === "\t")) valueStart += 1
  const valueEnd = trimmedScalarEnd(text, valueStart, lineEnd)
  return {
    lineStart,
    lineEnd,
    indent,
    list,
    bodyStart,
    key,
    keyStart,
    keyEnd,
    valueStart,
    valueEnd,
    value: text.slice(valueStart, valueEnd),
  }
}

type ScanResult = {
  stack: StackEntry[]
  token: LineToken
  parentPath: Array<string | number>
}

/** Walk the document up to (not including) `targetLine` and resolve its parent path. */
function scanToLine(text: string, targetLineStart: number): ScanResult {
  let lineStart = 0
  const stack: StackEntry[] = []
  while (lineStart < targetLineStart) {
    const token = lineToken(text, lineStart)
    consumeToken(stack, token)
    lineStart = token.lineEnd + 1
  }
  const token = lineToken(text, targetLineStart)
  const parentPath = parentPathFor(stack, token)
  return { stack, token, parentPath }
}

function consumeToken(stack: StackEntry[], token: LineToken): void {
  const effectiveIndent = token.indent + (token.list ? 2 : 0)
  const popIndent = token.list ? token.indent : effectiveIndent
  while (stack.length > 0) {
    const top = stack.at(-1)
    if (!top || top.indent < popIndent) break
    stack.pop()
  }
  if (token.list) {
    const owner = stack.at(-1)
    if (!owner) return
    const index = owner.nextIndex
    owner.nextIndex += 1
    const itemPath = [...owner.path, index]
    stack.push({ indent: token.indent, path: itemPath, nextIndex: 0 })
    if (token.key) {
      stack.push({ indent: token.indent + 2, path: [...itemPath, token.key], nextIndex: 0 })
    }
    return
  }
  if (!token.key) return
  stack.push({ indent: token.indent, path: [...(stack.at(-1)?.path ?? []), token.key], nextIndex: 0 })
}

function parentPathFor(stack: StackEntry[], token: LineToken): Array<string | number> {
  if (token.list) {
    const owner = [...stack].reverse().find((entry) => entry.indent < token.indent)
    if (!owner) return []
    return [...owner.path, owner.nextIndex]
  }
  const parent = [...stack].reverse().find((entry) => entry.indent < token.indent)
  return parent ? [...parent.path] : []
}

export type CursorContext = {
  token: LineToken
  /** Path including the key under the cursor; parent path when typing a new key. */
  path: Array<string | number>
  parentPath: Array<string | number>
  /** True when the cursor sits on the key token (or on a new partial key). */
  atKey: boolean
  /** True when the cursor sits after `key:` (including an empty value). */
  atValue: boolean
}

/** Resolve the key path and value/key context under a cursor. */
export function cursorContext(text: string, position: number): CursorContext {
  const safe = Math.max(0, Math.min(text.length, position))
  const lineStart = text.lastIndexOf("\n", Math.max(0, safe - 1)) + 1
  const { token, parentPath } = scanToLine(text, lineStart)
  const inKeyToken = token.key !== null && safe >= token.keyStart && safe <= token.keyEnd
  const atValue = token.key !== null && !inKeyToken && safe >= token.keyEnd
  return {
    token,
    parentPath,
    path: token.key ? [...parentPath, token.key] : parentPath,
    atKey: !atValue,
    atValue,
  }
}

/** Full path of the key on a line, including list indexes. */
export function linePath(text: string, token: LineToken): Array<string | number> {
  const { parentPath } = scanToLine(text, token.lineStart)
  if (token.key) return [...parentPath, token.key]
  return parentPath
}

export type PathEntry = {
  path: Array<string | number>
  token: LineToken
  keyLine: number
  blockEnd: number
}

/** Locate a mapping key by path, with the end of its indented block. */
export function findPathEntry(text: string, path: Array<string | number>): PathEntry | null {
  let lineStart = 0
  while (lineStart <= text.length) {
    const token = lineToken(text, lineStart)
    if (token.key !== null) {
      const candidate = linePath(text, token)
      if (path.length === candidate.length && path.every((part, index) => candidate[index] === part)) {
        return {
          path,
          token,
          keyLine: token.lineStart,
          blockEnd: blockEndFor(text, token),
        }
      }
    }
    if (token.lineEnd >= text.length) break
    lineStart = token.lineEnd + 1
  }
  return null
}

function blockEndFor(text: string, token: LineToken): number {
  let cursor = token.lineEnd + 1
  while (cursor <= text.length) {
    const next = lineToken(text, cursor)
    if (next.lineStart >= text.length) return text.length
    if (next.lineEnd > cursor && next.indent <= token.indent) return cursor
    if (next.lineEnd >= text.length) break
    cursor = next.lineEnd + 1
  }
  return text.length
}

/** Position of the first character of a key, when it exists. */
export function findPathPosition(text: string, path: Array<string | number>): number | null {
  const entry = findPathEntry(text, path)
  return entry ? entry.token.keyStart : null
}

/** Scalar range of the key under the cursor, or null when the cursor is on the key. */
export function scalarRangeAt(text: string, position: number): { from: number; to: number } | null {
  const safe = Math.max(0, Math.min(text.length, position))
  const lineStart = text.lastIndexOf("\n", Math.max(0, safe - 1)) + 1
  const token = lineToken(text, lineStart)
  if (!token.key) return null
  if (safe < token.valueStart || safe > token.lineEnd) return null
  if (safe <= token.keyEnd) return null
  return { from: token.valueStart, to: token.valueEnd }
}

/** Key token range under the cursor (end is exclusive). */
export function keyRangeAt(text: string, position: number): { from: number; to: number } | null {
  const safe = Math.max(0, Math.min(text.length, position))
  const lineStart = text.lastIndexOf("\n", Math.max(0, safe - 1)) + 1
  const token = lineToken(text, lineStart)
  if (!token.key) return null
  if (safe < token.keyStart || safe > token.keyEnd) return null
  return { from: token.keyStart, to: token.keyEnd }
}

/** Root mapping keys with the position where they start. */
export function topLevelTargets(text: string): Array<{ key: string; position: number }> {
  const targets: Array<{ key: string; position: number }> = []
  let lineStart = 0
  while (lineStart <= text.length) {
    const token = lineToken(text, lineStart)
    if (token.indent === 0 && !token.list && token.key) {
      targets.push({ key: token.key, position: token.keyStart })
    }
    if (token.lineEnd >= text.length) break
    lineStart = token.lineEnd + 1
  }
  return targets
}

/** Zero-based line index containing a position. */
export function lineAt(text: string, position: number): number {
  const safe = Math.max(0, Math.min(text.length, position))
  return text.slice(0, safe).split("\n").length - 1
}

/** Start offset of a one-based line number. */
export function lineStartForNumber(text: string, lineNumber: number): number {
  const target = Math.max(1, Math.floor(lineNumber)) - 1
  let start = 0
  for (let index = 0; index < target; index += 1) {
    const next = text.indexOf("\n", start)
    if (next < 0) return text.length
    start = next + 1
  }
  return start
}
