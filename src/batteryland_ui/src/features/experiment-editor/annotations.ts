import type { ParameterDescriptor } from "./schema-model"

/**
 * Constructor annotations arrive from the provider catalog in Python typing
 * style (`int`, `str | None`, `Literal["mse", "mae"]`, …).  These helpers only
 * format that declaration text; they never add provider knowledge.
 */

export type AnnotationKind = "integer" | "number" | "boolean" | "json" | "text"

export type AnnotationInfo = {
  raw: string
  literals: string[]
  kind: AnnotationKind
  description: string
}

const empty: AnnotationInfo = { raw: "", literals: [], kind: "text", description: "" }

export function annotationLiterals(annotation: unknown): string[] {
  if (typeof annotation !== "string") return []
  const match = /Literal\s*\[([^\]]*)\]/.exec(annotation)
  if (!match) return []
  return match[1]
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean)
}

export function annotationInfo(annotation: unknown, value?: unknown): AnnotationInfo {
  const raw = typeof annotation === "string" ? annotation : ""
  if (!raw && value === undefined) return empty
  const literals = annotationLiterals(raw)
  const hint = raw.toLowerCase()
  let kind: AnnotationKind = "text"
  if (typeof value === "boolean" || hint.includes("bool")) kind = "boolean"
  else if (typeof value === "number") kind = "number"
  else if (hint.includes("dict") || hint.includes("list") || hint.includes("tuple")) kind = "json"
  else if (/\bint\b/.test(hint)) kind = "integer"
  else if (/\bfloat\b|\bnumber\b/.test(hint)) kind = "number"
  return { raw, literals, kind, description: describeAnnotation(raw, kind) }
}

export function describeAnnotation(raw: string, kind?: AnnotationKind): string {
  const literals = annotationLiterals(raw)
  if (literals.length > 0) return `可选值：${literals.join("、")}`
  if (kind === "json") return "使用 YAML/JSON 结构。"
  if (kind === "integer") return "填写整数。"
  if (kind === "number") return "填写数字。"
  if (kind === "boolean") return "填写 true 或 false。"
  return ""
}

function scalarDefault(parameter: ParameterDescriptor): string | null {
  if (parameter.has_default === false || !Object.hasOwn(parameter, "default")) return null
  const value = parameter.default
  if (value === null || typeof value === "object") return null
  return String(value)
}

/** Compact completion detail: required, annotation summary, default. */
export function parameterDetail(parameter: ParameterDescriptor): string {
  const info = annotationInfo(parameter.annotation)
  const parts: string[] = []
  if (parameter.required === true) parts.push("必填")
  if (info.description) parts.push(info.description.replace(/。$/, ""))
  const defaultValue = scalarDefault(parameter)
  if (defaultValue !== null) parts.push(`默认 ${defaultValue}`)
  return parts.join(" · ")
}

/** Hover body: every declaration fact, plus a description when the catalog has one. */
export function parameterHover(parameter: ParameterDescriptor, description?: string): string {
  const info = annotationInfo(parameter.annotation)
  const lines: string[] = []
  lines.push(parameterDetail(parameter) || "未声明参数类型")
  if (info.raw) lines.push(`类型标注：${info.raw}`)
  if (description) lines.push(description)
  if (parameter.required === true) lines.push("必填项缺失时服务端校验会失败。")
  return lines.join("\n")
}

export const undeclaredRequiredHint = "必填项未声明类型；请填写后由服务端校验"
