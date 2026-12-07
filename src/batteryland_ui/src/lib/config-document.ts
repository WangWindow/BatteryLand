import { isMap, isSeq, parseDocument, YAMLSeq } from "yaml"

export type Data = Record<string, unknown>
export type ConfigComponent = {
  type?: string
  name?: string
  params?: Data
  [key: string]: unknown
}
export type ConfigDocument = ReturnType<typeof parseDocument>
export type ParsedConfig = {
  document: ConfigDocument
  value: Data
  error: Error | null
}

export type ComponentEntry = {
  scope: string
  index: number | null
  component: ConfigComponent
  name: string
  repeated: boolean
}

export function isRecord(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function parseYamlDocument(text: string): ParsedConfig {
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) {
      return {
        document,
        value: {},
        error: new Error(document.errors.map((item) => item.message).join("\n")),
      }
    }
    const value = document.toJS({ maxAliasCount: 100 }) as unknown
    if (!isRecord(value)) {
      return {
        document,
        value: {},
        error: new Error("YAML 根节点需要是配置对象。"),
      }
    }
    return { document, value, error: null }
  } catch (error) {
    return {
      document: parseDocument(""),
      value: {},
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }
}

export function serializeYaml(document: ConfigDocument): string {
  return document.toString({ lineWidth: 100 })
}

/**
 * The yaml lib stores plain objects verbatim when written with setIn/set —
 * and an empty `{}` value then rejects every later nested write ("Expected
 * YAML collection").  Nodeify object values before writing them.
 */
export function nodeify(document: ConfigDocument, value: unknown): unknown {
  return document.createNode(value)
}

export function scopeNames(value: Data): string[] {
  return Object.keys(value).filter((scope) => scope !== "mate" && scope !== "task")
}

export function scopeShape(value: Data, scope: string): "missing" | "object" | "list" {
  const raw = value[scope]
  if (Array.isArray(raw)) return "list"
  if (isRecord(raw)) return "object"
  return "missing"
}

export function listComponentEntries(value: Data, scope: string): ComponentEntry[] {
  const raw = value[scope]
  if (Array.isArray(raw)) {
    return raw.flatMap((item, index) => {
      if (!isRecord(item)) return []
      const component = item as ConfigComponent
      const repeated = true
      return [
        {
          scope,
          index,
          component,
          name: effectiveComponentName(component, scope, repeated),
          repeated,
        },
      ]
    })
  }
  if (!isRecord(raw)) return []
  const component = raw as ConfigComponent
  return [
    {
      scope,
      index: null,
      component,
      name: effectiveComponentName(component, scope, false),
      repeated: false,
    },
  ]
}

export function effectiveComponentName(component: ConfigComponent, scope: string, repeated: boolean): string {
  if (typeof component.name === "string" && component.name.trim()) return component.name.trim()
  const type = typeof component.type === "string" ? component.type.trim() : ""
  return repeated ? type || scope : scope
}

export function collectComponentNames(value: Data): string[] {
  const names: string[] = []
  for (const scope of scopeNames(value)) {
    for (const entry of listComponentEntries(value, scope)) names.push(entry.name)
  }
  return names
}

export function duplicateComponentNames(value: Data): Set<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of collectComponentNames(value)) {
    if (seen.has(name)) duplicates.add(name)
    else seen.add(name)
  }
  return duplicates
}

export function uniqueComponentName(value: Data, preferred: string): string {
  const names = new Set(collectComponentNames(value))
  const base = preferred.trim() || "component"
  if (!names.has(base)) return base
  let suffix = 2
  while (names.has(`${base}_${suffix}`)) suffix += 1
  return `${base}_${suffix}`
}

export function collectReferences(value: Data): Map<string, number> {
  const references = new Map<string, number>()
  visitReferenceValues(value, (item) => {
    if (typeof item !== "string" || !item.startsWith("@") || item.length === 1) return
    const name = item.slice(1)
    references.set(name, (references.get(name) ?? 0) + 1)
  })
  return references
}

export function unresolvedReferences(value: Data): string[] {
  const names = new Set(collectComponentNames(value))
  const inputs = new Set([
    ...Object.keys(isRecord(value.mate) ? value.mate : {}),
    "task",
    "__experiment_path__",
  ])
  return [...collectReferences(value).keys()].filter((name) => !names.has(name) && !inputs.has(name))
}

export function renameReferences(document: ConfigDocument, previous: string, next: string): void {
  if (!previous || previous === next) return
  const value = document.toJS({ maxAliasCount: 100 }) as Data
  visitReferenceValues(value, (item, path) => {
    if (item === `@${previous}`) document.setIn(path, `@${next}`)
  })
}

export function setComponentField(
  document: ConfigDocument,
  scope: string,
  index: number | null,
  field: string,
  value: unknown,
): void {
  const path = componentPath(scope, index)
  path.push(field)
  if (value === undefined) document.deleteIn(path)
  else document.setIn(path, value)
}

export function setComponentParam(
  document: ConfigDocument,
  scope: string,
  index: number | null,
  name: string,
  value: unknown,
): void {
  const path = componentPath(scope, index)
  if (!document.hasIn([...path, "params"])) {
    document.setIn([...path, "params"], nodeify(document, {}))
  }
  const paramPath = [...path, "params", name]
  if (value === undefined) document.deleteIn(paramPath)
  else
    document.setIn(paramPath, value === null || typeof value !== "object" ? value : nodeify(document, value))
}

/**
 * Model and data-factory parameters that describe the same physical setting and
 * must stay equal for the data tensors to fit the model.  Editing one updates
 * the other only when the target already has that field, so importing a config
 * for another model never grows new parameters.
 */
const linkedComponentParams: Record<string, Array<{ scope: string; name: string }>> = {
  "datafactory.charge_discharge_len": [{ scope: "model", name: "charge_discharge_length" }],
  "model.charge_discharge_length": [{ scope: "datafactory", name: "charge_discharge_len" }],
  "datafactory.early_cycle_threshold": [{ scope: "model", name: "early_cycle_threshold" }],
  "model.early_cycle_threshold": [{ scope: "datafactory", name: "early_cycle_threshold" }],
}

export function setLinkedComponentParam(
  document: ConfigDocument,
  scope: string,
  index: number | null,
  name: string,
  value: unknown,
): void {
  setComponentParam(document, scope, index, name, value)
  const links = linkedComponentParams[`${scope}.${name}`]
  if (!links || value === undefined) return
  for (const link of links) {
    // Only mirror onto a target that already declares the field; YAML nodes are
    // not plain records, so ask the document itself.
    const path = [link.scope, "params", link.name]
    if (document.hasIn(path)) document.setIn(path, value)
  }
}

export function addComponent(document: ConfigDocument, scope: string, component: ConfigComponent): void {
  const node = document.getIn([scope], true)
  if (node && isMap(node)) {
    // Promote the existing node instead of rebuilding it, so its comments and
    // anchors stay attached. A singleton gets its effective name materialized
    // before promotion, preserving @references that used the scope name.
    const existingName = node.get("name")
    if (typeof existingName !== "string" || !existingName.trim()) node.set("name", scope)
    const sequence = new YAMLSeq()
    sequence.add(node)
    sequence.add(nodeify(document, component))
    document.setIn([scope], sequence)
    return
  }
  if (node && isSeq(node)) {
    document.addIn([scope], nodeify(document, component))
    return
  }
  document.setIn([scope], nodeify(document, component))
}

export function removeComponent(document: ConfigDocument, scope: string, index: number | null): void {
  document.deleteIn(componentPath(scope, index))
}

export function changeComponentType(
  document: ConfigDocument,
  scope: string,
  index: number | null,
  nextType: string,
  currentName: string,
): void {
  const path = componentPath(scope, index)
  if (!document.hasIn([...path, "name"])) {
    // Keep the previous effective name so existing @references stay valid.
    document.setIn([...path, "name"], currentName)
  }
  document.setIn([...path, "type"], nextType)
  document.deleteIn([...path, "params"])
}

export const batteryFactoryType = "BatteryLifeDatasetFactory"
const retiredBatteryFactoryType = "batterylandbatterylifedatasetfactory"
const batteryFactoryTypes = new Set(["batterylifedatasetfactory", retiredBatteryFactoryType])

/** Rewrite the retired BatteryLand factory name to DeepPlatform's factory. */
export function normalizeDataFactoryAlias(document: ConfigDocument): boolean {
  const value = document.toJS({ maxAliasCount: 100 }) as Data
  const factories = value.datafactory
  let changed = false
  const update = (factory: unknown, path: Array<string | number>) => {
    if (!isRecord(factory) || typeof factory.type !== "string") return
    if (factory.type.toLowerCase() !== retiredBatteryFactoryType) return
    document.setIn([...path, "type"], batteryFactoryType)
    changed = true
  }
  if (Array.isArray(factories)) {
    factories.forEach((factory, index) => {
      update(factory, ["datafactory", index])
    })
  } else if (isRecord(factories)) {
    update(factories, ["datafactory"])
  }
  return changed
}

/** Return the text unchanged unless a saved draft still names the retired factory. */
export function normalizeConfigText(text: string): string {
  const parsed = parseYamlDocument(text)
  if (parsed.error || !isRecord(parsed.value)) return text
  return normalizeDataFactoryAlias(parsed.document) ? serializeYaml(parsed.document) : text
}

export function setDatasetInDocument(document: ConfigDocument, dataset: string): void {
  const value = document.toJS({ maxAliasCount: 100 }) as Data
  const factories = value.datafactory
  const update = (factory: unknown, path: Array<string | number>) => {
    if (!isRecord(factory) || typeof factory.type !== "string") return
    if (!batteryFactoryTypes.has(factory.type.toLowerCase())) return
    if (factory.type.toLowerCase() === retiredBatteryFactoryType) {
      document.setIn([...path, "type"], batteryFactoryType)
    }
    if (!isRecord(factory.params)) document.setIn([...path, "params"], nodeify(document, {}))
    document.setIn([...path, "params", "dataset"], dataset)
  }
  if (Array.isArray(factories)) {
    factories.forEach((factory, index) => {
      update(factory, ["datafactory", index])
    })
  } else if (isRecord(factories)) {
    update(factories, ["datafactory"])
  }
}

function componentPath(scope: string, index: number | null): Array<string | number> {
  return index === null ? [scope] : [scope, index]
}

function visitReferenceValues(
  value: Data,
  visit: (item: unknown, path: Array<string | number>) => void,
): void {
  const visitParams = (params: unknown, path: Array<string | number>) => {
    if (!isRecord(params)) return
    walk(params, path, visit)
  }
  for (const scope of scopeNames(value)) {
    const raw = value[scope]
    if (Array.isArray(raw)) {
      raw.forEach((item, index) => {
        if (!isRecord(item)) return
        visitParams(item.params, [scope, index, "params"])
      })
      continue
    }
    if (isRecord(raw)) visitParams(raw.params, [scope, "params"])
  }
  if (isRecord(value.task)) visitParams(value.task.params, ["task", "params"])
}

function walk(
  value: unknown,
  path: Array<string | number>,
  visit: (item: unknown, path: Array<string | number>) => void,
  ancestors = new Set<object>(),
  depth = 0,
): void {
  if (depth > 100) return
  if (value === null || typeof value !== "object") {
    visit(value, path)
    return
  }
  if (ancestors.has(value)) return
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(item, [...path, index], visit, ancestors, depth + 1)
      })
    } else if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) {
        walk(item, [...path, key], visit, ancestors, depth + 1)
      }
    }
  } finally {
    ancestors.delete(value)
  }
}
