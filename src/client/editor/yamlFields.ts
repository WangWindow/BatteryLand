import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml"
import { yamlLimit } from "../../contracts/http/experiments"

export interface Token {
  path: string
  key: string
  value: string
  kind?: string
  line: number
  indent: number
  keyEnd: number
  start: number
  end: number
}

export type Entries = ReadonlyMap<string, Token>
export const normalizePath = (path: string) => path.replace(/\.\d+(?=\.|$)/g, "")

/** Use the same parser as validation. A list item has its own type, name and params. */
export function fieldsIn(text: string) {
  const entries = new Map<string, Token>()
  const lines = new Map<number, Token[]>()
  const counter = new LineCounter()
  function index(node: unknown, parent: string, depth = 0) {
    if (depth > 38) return
    if (isSeq(node)) {
      for (const [i, item] of node.items.entries()) index(item, `${parent}.${i}`, depth + 1)
      return
    }
    if (!isMap(node)) return
    for (const { key, value } of node.items) {
      if (!isScalar(key) || !key.range || typeof key.value !== "string") continue
      const { line, col } = counter.linePos(key.range[0])
      const keyEnd = counter.linePos(key.range[1]).col
      const path = parent ? `${parent}.${key.value}` : key.value
      const tail = text.slice(key.range[1]).match(/^[ \t]*:[ \t]*/)?.[0]
      if (tail === undefined) continue
      const start = keyEnd + tail.length
      const scalar = isScalar(value)
      const range = scalar || isSeq(value) ? value.range : undefined
      const finish = range && counter.linePos(range[1])
      const end = finish?.line === line ? Math.max(start, finish.col) : start
      const token: Token = {
        path,
        key: key.value,
        value: scalar ? String(value.value ?? "") : "",
        kind: scalar ? typeof value.value : undefined,
        line,
        indent: col - 1,
        keyEnd,
        start,
        end,
      }
      entries.set(path, token)
      const tokens = lines.get(line) ?? []
      tokens.push(token)
      lines.set(line, tokens)
      index(value, path, depth + 1)
    }
  }
  try {
    const doc = parseDocument(text.slice(0, yamlLimit), { lineCounter: counter, prettyErrors: false })
    index(doc.contents, "")
  } catch {
    // Incomplete input can exceed the parser depth limit. Validation owns the diagnostic.
  }
  const sections = Array.from(entries.keys()).filter((path) => !path.includes("."))
  const at = (line: number, column: number) => {
    const tokens = lines.get(line)
    return tokens?.findLast((token) => token.indent < column) ?? tokens?.[0]
  }
  return { entries, at, sections }
}

/** Component names default to the scope for a mapping and the declared type for a list item. */
export function references(entries: Entries, filter?: string) {
  const refs = new Map<string, Token>()
  for (const token of entries.values()) {
    const [scope, key, nested] = normalizePath(token.path).split(".")
    if (!scope || scope === "mate" || (filter && scope !== filter) || key !== "type" || nested || !token.value) continue
    const owner = token.path.slice(0, -5)
    const name = entries.get(`${owner}.name`)
    refs.set(name?.value || (owner === scope ? scope : token.value), name ?? token)
  }
  return refs
}

export function definitionOf(value: string | undefined, entries: Entries) {
  if (!value?.startsWith("@")) return
  const name = value.slice(1)
  return entries.get(`mate.${name}`) ?? references(entries).get(name)
}
