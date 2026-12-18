import type {
  Assignment,
  DatasetMember,
  Role,
  RoleCounts,
  SplitParameters,
  SplitPreview,
} from "../../../contracts/http/datasets"

export interface Row extends DatasetMember {
  assignment: Assignment
  related: number
  pinned?: Role
}

export function memberRows(members: DatasetMember[], split: SplitPreview, pins: SplitParameters["pins"]) {
  const fixed = new Map(pins.map((pin) => [pin.id, pin.role]))
  const assignments = new Map<string, Assignment>()
  const sizes = new Map<string, number>()
  for (const a of split.assignments) {
    sizes.set(a.groupKey, (sizes.get(a.groupKey) ?? 0) + 1)
    assignments.set(a.id, a)
  }
  const rows: Row[] = []
  for (const file of members) {
    const assignment = assignments.get(file.id)
    if (assignment)
      rows.push({ ...file, assignment, related: sizes.get(assignment.groupKey) ?? 1, pinned: fixed.get(file.id) })
  }
  return rows
}

export function statistics(rows: Row[], field: "group" | "material") {
  const groups = new Map<string, RoleCounts>()
  for (const row of rows) {
    const key = row[field]
    const counts = groups.get(key) ?? { train: 0, validation: 0, test: 0, excluded: 0 }
    counts[row.assignment.role]++
    groups.set(key, counts)
  }
  return Array.from(groups, ([name, counts]) => ({ name, ...counts }))
}
