import type { Schema } from "@/api/types"
import type { ClassificationRow } from "./model"

export type TrajectoryRecord = Schema["TrajectoryItem"]

export type TrajectoryGroupKey = "source" | "cathode" | "form_factor" | "capacity_band"

export const TRAJECTORY_GROUPS: { key: TrajectoryGroupKey; label: string }[] = [
  { key: "source", label: "数据来源" },
  { key: "cathode", label: "正极体系" },
  { key: "form_factor", label: "电池形态" },
  { key: "capacity_band", label: "容量档位" },
]

/** Legacy hue wheel; lightness still encodes the per-source label rank. */
export const TRAJECTORY_HUES = [190, 25, 270, 140, 335, 205, 65, 285, 165, 10, 225, 100, 305, 45]

export function trajectoryGroupValue(cell: ClassificationRow, key: TrajectoryGroupKey): string {
  if (key === "source") return cell.source_name
  return cell.categories[key]
}

export const TRAJECTORY_SAMPLE_LIMIT = 300

/**
 * Drawable cells for the current filter, capped at `limit` by striding over the
 * catalogue order. A source that straddles two buckets still keeps a cell.
 */
export function trajectorySampleCells(
  cells: ClassificationRow[],
  limit = TRAJECTORY_SAMPLE_LIMIT,
): ClassificationRow[] {
  const drawable = cells.filter((cell) => cell.valid_discharge_points > 0)
  if (drawable.length <= limit) return drawable

  const stride = drawable.length / limit
  const picked = new Set<number>()
  for (let index = 0; index < limit; index++) {
    picked.add(Math.min(drawable.length - 1, Math.floor(index * stride + stride / 2)))
  }

  const counts = new Map<string, number>()
  for (const index of picked) {
    const source = drawable[index].source_id
    counts.set(source, (counts.get(source) ?? 0) + 1)
  }
  for (const [source, first] of firstIndexBySource(drawable)) {
    if (counts.has(source)) continue
    // Replace an extra cell from the most represented source with this one.
    const victim = [...picked]
      .sort((left, right) => right - left)
      .find((index) => {
        const sourceId = drawable[index].source_id
        const count = counts.get(sourceId) ?? 0
        if (count <= 1) return false
        counts.set(sourceId, count - 1)
        return true
      })
    if (victim == null) break
    picked.delete(victim)
    picked.add(first)
    counts.set(source, 1)
  }

  return [...picked].sort((left, right) => left - right).map((index) => drawable[index])
}

function firstIndexBySource(cells: ClassificationRow[]): Map<string, number> {
  const first = new Map<string, number>()
  cells.forEach((cell, index) => {
    if (!first.has(cell.source_id)) first.set(cell.source_id, index)
  })
  return first
}

/** Stable hue order across filters: Chinese locale sort of the visible groups. */
export function trajectoryGroups(cells: ClassificationRow[], key: TrajectoryGroupKey): string[] {
  return [...new Set(cells.map((cell) => trajectoryGroupValue(cell, key)))].sort((left, right) =>
    left.localeCompare(right, "zh-CN"),
  )
}

/**
 * Legacy colouring: the hue follows the group, the lightness follows the cell
 * label rank inside its source. Unlabeled cells keep a mid lightness.
 */
export function trajectoryColor(rank: number | undefined, groupIndex: number): string {
  const hue = TRAJECTORY_HUES[groupIndex % TRAJECTORY_HUES.length]
  const lightness = rank == null ? 48 : 61 - rank * 25
  return `hsl(${hue} 62% ${lightness}%)`
}

/** Rank labels from 0 (shortest life) to 1 (longest) inside each source. */
export function labelRanks(cells: ClassificationRow[]): Map<string, number> {
  const bySource = new Map<string, ClassificationRow[]>()
  for (const cell of cells) {
    if (typeof cell.label !== "number" || !Number.isFinite(cell.label)) continue
    const group = bySource.get(cell.source_id) ?? []
    group.push(cell)
    bySource.set(cell.source_id, group)
  }
  const ranks = new Map<string, number>()
  for (const group of bySource.values()) {
    group.sort(
      (left, right) =>
        (left.label ?? 0) - (right.label ?? 0) ||
        left.file_name.localeCompare(right.file_name, "zh-CN", { numeric: true }),
    )
    group.forEach((cell, index) => {
      ranks.set(cell.battery_id, group.length === 1 ? 0.5 : index / (group.length - 1))
    })
  }
  return ranks
}

/**
 * ECharts line data for one trajectory. Null entries split segments where the
 * source has no finite relative capacity, and `maxCycle` clips the view.
 */
export function trajectorySeriesData(
  points: TrajectoryRecord["points"],
  maxCycle: number | null,
): (number[] | null)[] {
  if (!points) return []
  const count = Math.min(points.cycle.length, points.relative.length)
  const data: (number[] | null)[] = []
  let open = false
  for (let index = 0; index < count; index++) {
    const cycle = points.cycle[index]
    const relative = points.relative[index]
    const valid =
      typeof cycle === "number" &&
      Number.isFinite(cycle) &&
      typeof relative === "number" &&
      Number.isFinite(relative) &&
      (maxCycle == null || cycle <= maxCycle)
    if (!valid) {
      if (open) {
        data.push(null)
        open = false
      }
      continue
    }
    if (!open && data.length > 0 && data[data.length - 1] != null) data.push(null)
    data.push([cycle, relative])
    open = true
  }
  while (data.length > 0 && data[data.length - 1] == null) data.pop()
  return data
}

export function trajectoryIssueReason(item: TrajectoryRecord | undefined): string | null {
  if (!item) return "尚未生成轨迹"
  if (item.status === "ready") {
    return trajectorySeriesData(item.points, null).length > 0 ? null : "没有有效容量点"
  }
  if (item.status === "queued") return "分析已排队"
  if (item.status === "running") return "分析进行中"
  if (item.status === "missing") return item.reason ?? "源文件不可用"
  return item.reason ?? "读取失败"
}
