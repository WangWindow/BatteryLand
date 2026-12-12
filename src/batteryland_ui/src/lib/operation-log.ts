import type { OperationCategory, OperationLogEntry, OperationLogMeta } from "../api/types"

/** Filter options for the category select; the empty value means all categories. */
export function categoryOptions(meta?: OperationLogMeta | null): OperationCategory[] {
  return [{ value: "", label: "全部类别" }, ...(meta?.categories ?? [])]
}

/** Backend label for a category; falls back to the raw value when meta has not loaded. */
export function categoryLabel(meta: OperationLogMeta | null | undefined, value: string): string {
  return meta?.categories.find((category) => category.value === value)?.label ?? value
}

/**
 * Destination for a logged object, or null when today's UI has no page for
 * it. Log types without a detail route stay plain text — never a fake link.
 */
export function targetHref(entry: Pick<OperationLogEntry, "target_kind" | "target_id">): string | null {
  if (!entry.target_id) return null
  const id = encodeURIComponent(entry.target_id)
  switch (entry.target_kind) {
    case "experiment":
      return `/experiments/${id}`
    case "split":
      return `/data?view=datasets&open=${id}`
    case "analysis_run":
      return `/analysis/runs/${id}`
    case "component":
      return `/components?open=${id}`
    case "checkpoint":
      return `/weights?open=${id}`
    default:
      return null
  }
}

/** 对象 cell: prefer the target name, else a shortened id, else —. */
export function targetDisplay(entry: Pick<OperationLogEntry, "target_name" | "target_id">): string {
  if (entry.target_name) return entry.target_name
  if (entry.target_id) {
    return entry.target_id.length > 10 ? `${entry.target_id.slice(0, 10)}…` : entry.target_id
  }
  return "—"
}

function compact(value: string): string {
  return value.replace(/[\s「」『』《》"“”‘’'`：:·,，.。!！?？]/g, "")
}

/**
 * 说明 cell: keep the summary only when it says more than 操作 + 对象 already do
 * (for example cleared counts); "创建实验「X」" next to 操作"创建实验"、对象"X" adds
 * nothing.  Punctuation around names is ignored for that comparison.
 */
export function entrySummary(entry: OperationLogEntry): string | null {
  const text = entry.summary.trim()
  if (!text) return null
  let remainder = compact(text)
  if (entry.action) remainder = remainder.replaceAll(compact(entry.action), "")
  if (entry.target_name) remainder = remainder.replaceAll(compact(entry.target_name), "")
  return remainder ? text : null
}
