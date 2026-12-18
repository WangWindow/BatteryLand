import type { Group, Source } from "../../../contracts/http/data"

export function totals(source?: Pick<Source, "groups">): Omit<Group, "name"> {
  const total = { files: 0, matched: 0, invalid: 0, selected: 0, duplicates: 0, bytes: 0 }
  for (const group of source?.groups ?? []) {
    total.files += group.files
    total.matched += group.matched
    total.invalid += group.invalid
    total.selected += group.selected
    total.duplicates += group.duplicates
    total.bytes += group.bytes
  }
  return total
}
