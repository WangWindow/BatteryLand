import { api } from "@/api/client"
import type { Battery, Schema, Split } from "@/api/types"
import { partitions } from "@/lib/format"
import type { Selection } from "@/lib/selection"

export type Partition = (typeof partitions)[number]
export type PartitionScope = "all" | Partition

export const partitionColor: Record<Partition, string> = {
  train: "bg-chart-1",
  val: "bg-chart-2",
  test: "bg-chart-3",
}

/** Map every split payload member ID to its partition, so an all-members view can label rows. */
export function memberPartitionMap(payload: Split["payload"]): Map<string, Partition> {
  const result = new Map<string, Partition>()
  if (!payload) return result
  for (const partition of partitions) {
    const members = payload[partition]
    if (!Array.isArray(members)) continue
    for (const id of members) if (typeof id === "string") result.set(id, partition)
  }
  return result
}

/** Read every battery of a workbench selection, following pagination. */
export async function collectRows(selection: Selection): Promise<Battery[]> {
  const sourceSelections = Object.values(selection)
  const rows: Battery[] = []
  let page = 1
  while (true) {
    const result = await api.selectionPreview({ source_selections: sourceSelections }, page)
    rows.push(...result.items)
    if (rows.length >= result.total) return rows
    if (!result.items.length) throw new Error("目录已变化，请重新选择电池")
    page += 1
  }
}

/** Read every member of a logical dataset, following pagination. */
export async function collectLogicalRows(id: string): Promise<Battery[]> {
  const rows: Battery[] = []
  let page = 1
  while (true) {
    const result = await api.logicalDatasetMembers(id, page)
    rows.push(...result.items)
    if (rows.length >= result.total) return rows
    if (!result.items.length) throw new Error("逻辑数据集成员已变化，请重新打开")
    page += 1
  }
}

/** Read every member of an existing split and record its partition. */
export async function collectSplitRows(id: string) {
  const rows: Battery[] = [],
    assigned: Record<string, "train" | "val" | "test"> = {}
  for (const partition of partitions) {
    let page = 1
    while (true) {
      const result = await api.splitMembers(id, partition, page)
      rows.push(...result.items)
      for (const item of result.items) assigned[item.id] = partition
      if (!result.items.length || page * 100 >= result.total) break
      page += 1
    }
  }
  return { rows, assigned }
}

export function splitRootAliases(split: Split): string[] {
  return split.sources.flatMap((source) => (typeof source.root_alias === "string" ? [source.root_alias] : []))
}

export function resolutionLabel(status: string): string {
  return (
    {
      missing: "未找到文件",
      ambiguous: "文件名对应多个电池",
      duplicate_member: "文件重复出现在多个分组",
      empty_partition: "分组为空",
    }[status] ?? status
  )
}

export function providerPartitionMembers(payload: Split["payload"], partition: string): string[] {
  const providerSplit = payload?.provider_split
  if (!providerSplit || typeof providerSplit !== "object" || Array.isArray(providerSplit)) return []
  const members = (providerSplit as Record<string, unknown>)[partition]
  return Array.isArray(members) ? members.filter((name): name is string => typeof name === "string") : []
}

export function uniqueIssues(issues: Schema["ImportIssue"][]): Schema["ImportIssue"][] {
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = [
      issue.file_name,
      issue.status,
      issue.partition ?? "",
      (issue.candidates ?? []).map((candidate) => candidate.battery_id).join(","),
    ].join(":")
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
