/** True for plain object records, not arrays or null. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Narrow a nested config value to a record; null when it is not one. */
export function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

/** First non-empty string at a nested path, or null. */
export function nestedText(value: unknown, ...path: string[]): string | null {
  let current: unknown = value
  for (const key of path) current = record(current)?.[key]
  return typeof current === "string" && current.trim() ? current : null
}
