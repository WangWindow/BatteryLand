/**
 * Parameter annotation helpers shared by the structured fields and the YAML
 * hints.  Annotations arrive from the component catalog in Python typing style
 * (`int`, `str | None`, `Literal["mse", "mae"]`, …), so everything here is a
 * pure function over that text.
 */

export type ParameterSchema = {
  name?: unknown
  annotation?: unknown
  required?: unknown
  has_default?: unknown
  default?: unknown
  configurable?: unknown
}

export type AnnotationKind = "number" | "boolean" | "json" | "text"

export type AnnotationInfo = {
  /** Annotation text as declared, e.g. `Literal["mse", "mae"]`. */
  raw: string
  /** Choice values from `Literal[...]`, including inside Optional/Union. */
  literals: string[]
  kind: AnnotationKind
  /** One human line about the annotation; empty when it would only repeat the field. */
  description: string
}

const empty: AnnotationInfo = { raw: "", literals: [], kind: "text", description: "" }

/** Values of a `Literal[a, b]` annotation, tolerating Optional/Union wrappers. */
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
  else if (hint.includes("dict") || hint.includes("list")) kind = "json"
  else if (hint.includes("int") || hint.includes("float")) kind = "number"
  else if (Array.isArray(value) || (value !== null && value !== undefined && typeof value === "object")) {
    kind = "json"
  }
  return { raw, literals, kind, description: describeAnnotation(raw, kind) }
}

/** A short Chinese line for the annotation; "" for plain text, which needs no hint. */
export function describeAnnotation(raw: string, kind?: AnnotationKind): string {
  const literals = annotationLiterals(raw)
  if (literals.length > 0) return `可选值：${literals.join("、")}`
  if (kind === "json") return "用 JSON 编辑。"
  if (kind === "number") return "填写数字。"
  if (kind === "boolean") return "开或关。"
  return ""
}

/** Human text for hover/completion detail: annotation summary plus default. */
export function parameterDetail(parameter: ParameterSchema): string {
  const info = annotationInfo(parameter.annotation)
  const parts: string[] = []
  if (parameter.required === true) parts.push("必填")
  if (info.raw) parts.push(info.raw)
  if (parameter.has_default !== false && Object.hasOwn(parameter, "default")) {
    const value = parameter.default
    if (value !== null && typeof value !== "object") parts.push(`默认 ${String(value)}`)
  }
  return parts.join(" · ")
}

/**
 * Completion pop-up detail in the wording of the structured view: choices and
 * defaults in Chinese instead of the raw annotation (`Literal["mean", "sum"]`).
 */
export function parameterCompletionDetail(parameter: ParameterSchema): string {
  const info = annotationInfo(parameter.annotation)
  const parts: string[] = []
  if (parameter.required === true) parts.push("必填")
  if (info.description) parts.push(info.description.replace(/。$/, ""))
  if (parameter.has_default !== false && Object.hasOwn(parameter, "default")) {
    const value = parameter.default
    if (value !== null && typeof value !== "object") parts.push(`默认 ${String(value)}`)
  }
  return parts.join(" · ")
}

/** Placeholder for an unset field: the catalog default when it is scalar. */
export function defaultHint(parameter: ParameterSchema): string | undefined {
  if (parameter.has_default === false || !Object.hasOwn(parameter, "default")) return undefined
  const value = parameter.default
  if (value === null || typeof value === "object") return undefined
  return String(value)
}
