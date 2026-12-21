import { type Schema, Validator } from "@cfworker/json-schema"
import {
  type NumericParameter,
  type SimulationStrategy,
  type StrategyParameters,
  simulationStrategies,
} from "../http/federation"
import { constraintText } from "./components/schema"
import rules from "./flower.schema.json" with { type: "json" }

const schemas = rules.definitions as unknown as Record<SimulationStrategy, Schema>
const validators = Object.fromEntries(
  simulationStrategies.map((key) => [key, new Validator(schemas[key], "7", false)]),
) as Record<SimulationStrategy, Validator>
const fields = Object.assign({}, ...Object.values(schemas).map((schema) => schema.properties)) as Record<
  keyof StrategyParameters,
  Schema
>
export const strategyHints = Object.fromEntries(simulationStrategies.map((key) => [key, schemas[key].description]))
export const parameterHints = Object.fromEntries(
  Object.entries(fields).map(([key, rule]) => [key, `${rule.title} · ${constraintText(rule)} · 默认 ${rule.default}`]),
)
export const numericFields = (Object.keys(fields) as (keyof StrategyParameters)[]).flatMap((key) =>
  key === "server_optimizer" ? [] : [{ key, rule: fields[key] }],
)

export function strategyName(value: unknown) {
  if (typeof value === "string") return simulationStrategies.find((name) => name.toLowerCase() === value.toLowerCase())
}

/** Conditional JSON Schema branches disable parameters for a particular optimizer. */
export function strategyDefaults(strategy: SimulationStrategy, optimizer?: string): StrategyParameters {
  const defaults: StrategyParameters = {}
  const schema = schemas[strategy]
  if (schema.properties?.server_optimizer) defaults.server_optimizer = optimizer ?? fields.server_optimizer.default
  for (const { key, rule } of numericFields) {
    if (schema.properties?.[key]) defaults[key] = rule.default
  }
  for (const issue of validators[strategy].validate(defaults).errors) {
    if (issue.keyword === "false") delete defaults[issue.instanceLocation.slice(2) as NumericParameter]
  }
  return defaults
}

export function validateParameters(
  strategy: SimulationStrategy,
  parameters: StrategyParameters,
  issue: (key: string, message: string) => void,
) {
  const defaults = strategyDefaults(strategy, parameters.server_optimizer)
  for (const key of schemas[strategy].required ?? []) {
    if (!Object.hasOwn(parameters, key)) issue(key, `请填写 ${parameterHints[key]}。`)
  }
  const invalid = new Set<string>()
  for (const [key, value] of Object.entries(parameters)) {
    if (typeof value === "number" && !Number.isFinite(value)) invalid.add(key)
  }
  for (const error of validators[strategy].validate(parameters).errors) {
    if (!error.instanceLocation.startsWith("#/")) continue
    invalid.add(decodeURIComponent(error.instanceLocation.slice(2)).replaceAll("~1", "/").replaceAll("~0", "~"))
  }
  for (const key of invalid) {
    const hint = Object.hasOwn(defaults, key) ? parameterHints[key] : undefined
    issue(key, hint ?? `${strategy} 当前不使用参数 ${key.slice(0, 60)}。`)
  }
}
