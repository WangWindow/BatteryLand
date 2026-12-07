import { number } from "@/lib/format"

export type ViewMode = "physical" | "logical"
export type BatteryViewMode = "cloud" | "list"

export function metadataValue(value: unknown, unit: string): string {
  return typeof value === "number" ? `${number(value)} ${unit}` : "—"
}

/** Number of members a source entry represents in the selection summary. */
export function selectionItemCount(
  item: { include_all: boolean; battery_ids?: string[] | null; excluded_battery_ids?: string[] | null },
  available: number,
): number {
  return item.include_all
    ? Math.max(0, available - (item.excluded_battery_ids?.length ?? 0))
    : (item.battery_ids?.length ?? 0)
}
