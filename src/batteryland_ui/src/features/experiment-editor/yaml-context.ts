import { isMap, parseDocument } from "yaml"

type LineToken = {
  indent: number
  key: string | null
}

function lineToken(line: string): LineToken {
  const indent = line.length - line.trimStart().length
  const trimmed = line.trimStart().replace(/^- /, "")
  const key = /^([A-Za-z_][\w.-]*):/.exec(trimmed)?.[1] ?? null
  return { indent, key }
}

/** Resolve the YAML key path under a CodeMirror cursor without requiring a complete document. */
export function yamlPathAt(text: string, position: number): string[] {
  const before = text.slice(0, Math.max(0, Math.min(text.length, position)))
  const lines = before.split("\n")
  const stack: Array<{ key: string; indent: number }> = []
  for (const line of lines) {
    const token = lineToken(line)
    if (!token.key) continue
    while (stack.length > 0) {
      const top = stack.at(-1)
      if (!top || top.indent < token.indent) break
      stack.pop()
    }
    stack.push({ key: token.key, indent: token.indent })
  }
  return stack.map((item) => item.key)
}

export function yamlPathPosition(text: string, path: string[]): number | null {
  if (path.length === 0) return null
  let lineStart = 0
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":")
    if (colon >= 0) {
      const position = lineStart + colon
      const candidate = yamlPathAt(text, position + 1)
      if (path.every((item, index) => candidate[index] === item)) {
        return lineStart + line.length - line.trimStart().length
      }
    }
    lineStart += line.length + 1
  }
  return null
}

export type YamlOutlineEntry = {
  key: string
  path: string[]
  position: number
  depth: 0 | 1
}

function mapEntries(node: unknown): Array<{ key: string; value: unknown }> {
  if (!isMap(node)) return []
  return node.items.flatMap((pair) => {
    const keyNode = pair.key
    const key =
      keyNode && typeof keyNode === "object" && "value" in keyNode
        ? (keyNode as { value?: unknown }).value
        : null
    return typeof key === "string" ? [{ key, value: pair.value }] : []
  })
}

/** Return navigable root keys and the immediate keys of mate/task when YAML is valid. */
export function yamlOutline(text: string): YamlOutlineEntry[] {
  if (!text.trim()) return []
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0 || !isMap(document.contents)) return []
    const entries: YamlOutlineEntry[] = []
    for (const { key, value } of mapEntries(document.contents)) {
      const path = [key]
      const position = yamlPathPosition(text, path)
      if (position === null) continue
      entries.push({ key, path, position, depth: 0 })
      if (key !== "mate" && key !== "task") continue
      for (const nested of mapEntries(value)) {
        const nestedPath = [key, nested.key]
        const nestedPosition = yamlPathPosition(text, nestedPath)
        if (nestedPosition !== null) {
          entries.push({ key: nested.key, path: nestedPath, position: nestedPosition, depth: 1 })
        }
      }
    }
    return entries
  } catch {
    return []
  }
}

/** Whole scalar span for contextual suggestions, including text to the cursor's right. */
export function yamlScalarRangeAt(text: string, position: number): { from: number; to: number } | null {
  const safePosition = Math.max(0, Math.min(text.length, position))
  const lineStart = text.lastIndexOf("\n", safePosition - 1) + 1
  const lineBreak = text.indexOf("\n", lineStart)
  const lineEnd = lineBreak < 0 ? text.length : lineBreak
  const line = text.slice(lineStart, lineEnd)
  const key = /^(\s*(?:-\s*)?[A-Za-z_][\w.-]*:[ \t]*)/.exec(line)
  if (!key) return null
  const from = lineStart + key[1].length
  if (safePosition < from) return null

  let quote: "'" | '"' | null = null
  let comment = line.length
  for (let index = key[1].length; index < line.length; index += 1) {
    const character = line[index]
    if (quote) {
      if (character === quote && line[index - 1] !== "\\") quote = null
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      continue
    }
    if (character === "#" && (index === key[1].length || /\s/.test(line[index - 1] ?? ""))) {
      comment = index
      break
    }
  }
  if (safePosition > lineStart + comment) return null
  const to = lineStart + line.slice(0, comment).trimEnd().length
  return { from, to: Math.max(from, to) }
}

/** Whole scalar or key token used by contextual inspector insertions. */
export function yamlCompletionRangeAt(
  text: string,
  position: number,
  prefixLength: number,
  replaceKey: boolean,
): { from: number; to: number } {
  const scalarRange = yamlScalarRangeAt(text, position)
  if (scalarRange) return scalarRange
  if (replaceKey) {
    const safePosition = Math.max(0, Math.min(text.length, position))
    const lineStart = text.lastIndexOf("\n", safePosition - 1) + 1
    const lineBreak = text.indexOf("\n", lineStart)
    const lineEnd = lineBreak < 0 ? text.length : lineBreak
    const line = text.slice(lineStart, lineEnd)
    const indentAndMarker = /^(\s*(?:-\s*)?)/.exec(line)?.[1] ?? ""
    const keyStart = lineStart + indentAndMarker.length
    const colon = line.indexOf(":", indentAndMarker.length)
    const tokenEnd = colon >= 0 ? colon : line.search(/\s|#/g) < 0 ? line.length : line.search(/\s|#/g)
    const keyEnd = lineStart + Math.max(indentAndMarker.length, tokenEnd)
    if (safePosition >= keyStart && safePosition <= keyEnd) return { from: keyStart, to: keyEnd }
  }
  return {
    from: Math.max(0, position - prefixLength),
    to: position,
  }
}
