import { type Document, isMap, isSeq, parseDocument } from "yaml"
import type { Component } from "../../api/types"
import {
  type ConfigComponent,
  type Data,
  isRecord,
  listComponentEntries,
  scopeNames,
} from "../../lib/config-document"
import { configTitles } from "../../lib/config-metadata"

/**
 * Inline lint rules for the YAML editor.  Pure functions over the document
 * text plus the component catalog; positions come from the YAML node ranges so
 * markers land on the offending text.  Server validation stays authoritative —
 * these are the hints shown while typing.
 */

export type ConfigDiagnostic = {
  from: number
  to: number
  severity: "error" | "warning"
  message: string
}

export type LintCatalog = {
  components: Component[]
}

function range(
  node: { range?: [number, number, number] | null },
  length: number,
): { from: number; to: number } {
  const start = node.range?.[0] ?? 0
  return { from: Math.min(start, Math.max(0, length - 1)), to: Math.min(start + 1, Math.max(1, length)) }
}

/** Names a parameter value can reference in this document. */
function definedNames(config: Data): Set<string> {
  const names = new Set<string>()
  for (const scope of scopeNames(config)) {
    for (const entry of listComponentEntries(config, scope)) names.add(entry.name)
  }
  for (const key of Object.keys(isRecord(config.mate) ? config.mate : {})) names.add(key)
  names.add("task")
  names.add("__experiment_path__")
  return names
}

function referenceDiagnostics(
  params: unknown,
  paramsNode: YamlMap | null | undefined,
  names: Set<string>,
  length: number,
  out: ConfigDiagnostic[],
): void {
  if (!isRecord(params)) return
  const found = new Set<string>()
  for (const value of Object.values(params)) {
    if (typeof value !== "string" || !value.startsWith("@") || value.length === 1) continue
    const name = value.slice(1)
    if (!names.has(name) && !found.has(name)) found.add(name)
  }
  if (found.size === 0) return
  // Point at the offending value node when it is a scalar under params.
  const valueNode = paramsNode?.items.find((pair) => {
    const source = (pair.value as { source?: string } | null)?.source ?? ""
    return [...found].some((name) => source === `@${name}` || source.includes(`@${name}`))
  })?.value as YamlNode | null | undefined
  const node: YamlNode = valueNode?.range ? valueNode : (paramsNode ?? { range: null })
  const { from, to } = range(node, length)
  out.push({
    from,
    to,
    severity: "error",
    message: `未定义的 @引用：${[...found].map((name) => `@${name}`).join("、")}`,
  })
}

type YamlNode = { range?: [number, number, number] | null }
type YamlMap = YamlNode & { items: Array<{ key: unknown; value: unknown }> }

function componentDiagnostics(
  scope: string,
  component: ConfigComponent,
  node: YamlMap,
  components: Component[],
  names: Set<string>,
  length: number,
  out: ConfigDiagnostic[],
): void {
  const type = typeof component.type === "string" ? component.type.trim() : ""
  const typeNode = node.items.find((pair) => (pair.key as { source?: string } | null)?.source === "type")
    ?.value as YamlNode | null | undefined
  if (type) {
    const known = components.some(
      (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
    )
    if (!known) {
      const title = configTitles[scope] ?? scope
      const { from, to } = typeNode?.range ? range(typeNode, length) : range(node, length)
      out.push({
        from,
        to,
        severity: "warning",
        message: `组件类型 ${type} 不在组件库的「${title}」中，保存前请确认拼写。`,
      })
    }
  }
  const entry = components.find(
    (item) =>
      item.scope === scope && typeof item.type === "string" && item.type.toLowerCase() === type.toLowerCase(),
  )
  const schema = isRecord(entry?.schema) ? entry.schema : null
  const declared = Array.isArray(schema?.params) ? (schema.params as Array<Record<string, unknown>>) : []
  const params = isRecord(component.params) ? component.params : null
  const paramsNode = node.items.find((pair) => (pair.key as { source?: string } | null)?.source === "params")
    ?.value as YamlMap | null | undefined
  const missing = declared
    .filter((item) => item.required === true && typeof item.name === "string" && item.configurable !== false)
    .map((item) => String(item.name))
    .filter((name) => !params || !Object.hasOwn(params, name))
  const missingNode = (paramsNode ?? node) as YamlNode
  if (missing.length > 0 && missingNode.range) {
    const { from, to } = range(missingNode, length)
    out.push({
      from,
      to,
      severity: "warning",
      message: `缺少必填参数：${missing.join("、")}。`,
    })
  }
  referenceDiagnostics(params, (paramsNode ?? null) as YamlMap | null, names, length, out)
}

function scopeDiagnostics(
  document: Document,
  config: Data,
  components: Component[],
  length: number,
  out: ConfigDiagnostic[],
): void {
  const names = definedNames(config)
  const contents = document.contents
  if (!isMap(contents)) return
  for (const pair of contents.items) {
    const keyNode = pair.key as { source?: string } | null
    const scope = typeof keyNode?.source === "string" ? keyNode.source : null
    if (!scope || scope === "mate" || scope === "task") continue
    const value = pair.value
    if (isMap(value)) {
      componentDiagnostics(
        scope,
        value.toJSON({ maxAliasCount: 10 }) as ConfigComponent,
        value,
        components,
        names,
        length,
        out,
      )
    } else if (isSeq(value)) {
      value.items.forEach((item) => {
        if (!isMap(item)) return
        componentDiagnostics(
          scope,
          item.toJSON({ maxAliasCount: 10 }) as ConfigComponent,
          item,
          components,
          names,
          length,
          out,
        )
      })
    }
  }
}

/** Syntax plus catalog diagnostics for the current document text. */
export function configDiagnostics(text: string, catalog: LintCatalog): ConfigDiagnostic[] {
  const out: ConfigDiagnostic[] = []
  const document = parseDocument(text)
  for (const error of document.errors) {
    const pos = typeof error.pos?.[0] === "number" ? error.pos[0] : 0
    out.push({
      from: Math.min(pos, Math.max(0, text.length - 1)),
      to: Math.min(pos + 1, Math.max(1, text.length)),
      severity: "error",
      message: error.message,
    })
  }
  if (document.errors.length === 0) {
    const value = document.toJS({ maxAliasCount: 100 })
    if (isRecord(value)) {
      scopeDiagnostics(document, value, catalog.components, text.length, out)
    } else if (text.trim()) {
      out.push({ from: 0, to: 1, severity: "error", message: "YAML 根节点需要是配置对象。" })
    }
  }
  return out
}
