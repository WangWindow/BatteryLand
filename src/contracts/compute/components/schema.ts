import { type Schema, Validator } from "@cfworker/json-schema"
import contract from "../../../deeplatform/schemas/deeplatform.schema.json" with { type: "json" }
import type { Declaration } from "../../http/components"
import type { Source, Warn } from "./catalog"

const definitions = contract.definitions as unknown as Record<string, Schema>
const validators = new WeakMap<Schema, Validator>()

export function schemaFor(scope: string, type: string): Schema | undefined {
  return definitions[`component:${scope}`]?.oneOf?.find((branch) => branch.title === type.toLowerCase())
}

/** Validate the envelope once. Select the matching oneOf branch per component below.
 * This avoids showing validation failures for every other type in the same scope. */
const envelope: Schema = {
  ...contract,
  definitions: Object.fromEntries(
    Object.entries(definitions).map(([key, schema]) => [key, schema.oneOf ? { type: schema.oneOf[0]?.type } : schema]),
  ),
} as Schema

const typeNames = {
  integer: "整数",
  number: "数值",
  string: "字符串",
  boolean: "布尔值",
  object: "映射",
  array: "列表",
  null: "空值",
} as const

/** Display the same provider constraints in the component table, hover and validation message. */
export function constraintText(rule?: Schema) {
  if (!rule) return ""
  if (rule.enum) return rule.enum.map((v) => JSON.stringify(v)).join("、")
  if (Object.hasOwn(rule, "const")) return JSON.stringify(rule.const)
  const fields: string[] = []
  if (typeof rule.type === "string") fields.push(typeNames[rule.type])
  if (rule.minimum !== undefined) fields.push(`≥ ${rule.minimum}`)
  if (rule.maximum !== undefined) fields.push(`≤ ${rule.maximum}`)
  if (typeof rule.exclusiveMinimum === "number") fields.push(`> ${rule.exclusiveMinimum}`)
  if (typeof rule.exclusiveMaximum === "number") fields.push(`< ${rule.exclusiveMaximum}`)
  if (rule.multipleOf !== undefined) fields.push(`${rule.multipleOf} 的倍数`)
  if (rule.minItems !== undefined) fields.push(`至少 ${rule.minItems} 项`)
  if (rule.maxItems !== undefined) fields.push(`最多 ${rule.maxItems} 项`)
  if (rule.minLength !== undefined) fields.push(`至少 ${rule.minLength} 个字符`)
  if (rule.maxLength !== undefined) fields.push(`最多 ${rule.maxLength} 个字符`)
  return fields.join("，")
}

function validate(schema: Schema, value: unknown, prefix: string, problem: Warn, component?: Declaration) {
  let errors: ReturnType<Validator["validate"]>["errors"]
  try {
    let validator = validators.get(schema)
    if (!validator) {
      validator = new Validator(structuredClone(schema), "7", false)
      validators.set(schema, validator)
    }
    errors = validator.validate(value).errors
  } catch (error) {
    if (!component) throw error
    problem(`${prefix}.type`, `${component.type} 的参数规范无法解析，请同步 DeepPlatform 或更新组件。`)
    return
  }
  const seen = new Set<string>()
  for (const issue of errors) {
    const parts = issue.instanceLocation
      .split("/")
      .slice(1)
      .map((key) => decodeURIComponent(key).replaceAll("~1", "/").replaceAll("~0", "~"))
    const path = [prefix, ...parts].filter(Boolean).join(".")
    if (seen.has(path)) continue
    if (parts.length === 2) {
      const [parent, key] = parts
      const group = parent && schema.properties?.[parent]
      const field = key && group && typeof group === "object" ? group.properties?.[key] : undefined
      const rule = parent === "params" ? component?.parameters.find((p) => p.name === key)?.constraint : field
      const hint = typeof rule === "object" && constraintText(rule)
      if (hint && !["properties", "required"].includes(issue.keyword)) {
        problem(path, `${path} 应为${hint}。`)
        seen.add(path)
        continue
      }
    }
    const property = issue.error.match(/property "([^"]+)"/i)?.[1]
    let target = path
    let message: string
    switch (issue.keyword) {
      case "required":
        target = [path, property].filter(Boolean).join(".")
        message = `缺少必填项 ${target}。`
        break
      case "false":
        message = `未声明参数 ${path}。`
        break
      case "not":
        message = `${path} 使用了框架保留名称或不可配置的组件。`
        break
      case "properties":
      case "items":
      case "patternProperties":
      case "additionalProperties":
      case "propertyNames":
      case "$ref":
      case "oneOf":
        continue
      case "type":
        message = `${path} 类型不符合配置要求。`
        break
      case "pattern":
      case "anyOf":
        message = `${path} 的格式不符合配置要求。`
        break
      default:
        message = `请核对 ${path} 的取值。`
    }
    if (!seen.has(target)) problem(target, message)
    seen.add(target)
  }
}

export function checkDocument(raw: Source, scopes: string[], problem: Warn) {
  // Dynamic scopes have their own component schemas supplied by the provider.
  const known = Object.fromEntries(
    Object.entries(raw).filter(([key]) => key === "mate" || Object.hasOwn(contract.properties, key.toLowerCase())),
  )
  validate(envelope, known, "", problem)
  if (raw.mate && typeof raw.mate === "object") {
    for (const name of Object.keys(raw.mate)) {
      const scope = name.toLowerCase()
      if (!Object.hasOwn(contract.properties, scope) && scopes.includes(scope))
        problem(`mate.${name}`, "名称与已登记的组件域冲突。")
    }
  }
}

export const factoryBindings = [
  "root_path",
  "split_dir",
  "data_root",
  "raw_root",
  "cache_dir",
  "cell_manifest",
  "num_workers",
]
export const federatedBindings = ["dataset", "eval_cycle_min", "eval_cycle_max"]

export function checkComponent(item: Source, definition: Declaration, path: string, mate: Source, problem: Warn) {
  const schema = definition.schema ?? schemaFor(definition.scope, definition.type)
  if (!schema) {
    problem(`${path}.type`, `${definition.type} 缺少参数规范，请在组件库同步 DeepPlatform。`)
    return
  }
  if (schema.not && !Object.keys(schema.not).length) {
    problem(`${path}.type`, schema.description ?? `${definition.type} 不能通过配置创建。`)
    return
  }
  const supplied =
    definition.scope === "datafactory"
      ? mate.federation
        ? [...factoryBindings, ...federatedBindings]
        : factoryBindings
      : []
  const implicit = definition.parameters.filter((p) => p.required && supplied.includes(p.name))
  let value = item
  if (
    implicit.length &&
    (item.params === undefined || (item.params && typeof item.params === "object" && !Array.isArray(item.params)))
  ) {
    value = { ...item, params: { ...Object.fromEntries(implicit.map((p) => [p.name, "@runtime"])), ...item.params } }
  }
  if (value.params && typeof value.params === "object" && !Array.isArray(value.params)) {
    const entries = Object.entries(value.params).map(([key, param]) => {
      if (typeof param === "string" && param.startsWith("@") && Object.hasOwn(mate, param.slice(1)))
        return [key, mate[param.slice(1)]]
      return [key, param]
    })
    value = { ...value, params: Object.fromEntries(entries) }
  }
  validate(
    schema,
    value,
    path,
    (at, message) => {
      const key = at.startsWith(`${path}.params.`) ? at.slice(path.length + 8) : ""
      const raw = key && item.params && typeof item.params === "object" ? Reflect.get(item.params, key) : undefined
      if (typeof raw === "string" && raw.startsWith("@") && Object.hasOwn(mate, raw.slice(1))) {
        problem(`mate.${raw.slice(1)}`, message)
      } else problem(at, message)
    },
    definition,
  )
}
