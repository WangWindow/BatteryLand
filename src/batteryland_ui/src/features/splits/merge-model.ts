import type { Schema, Split } from "@/api/types"

/** Toggle one source dataset while preserving selection order for stable previews. */
export function toggleMergeSource(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]
}

/** Resolve selected IDs to the current head version of each logical dataset. */
export function mergeSourceRefs(sources: Split[], selected: string[]): Schema["MergeSourceRef"][] {
  return selected.flatMap((id) => {
    const source = sources.find((item) => item.id === id)
    return source ? [{ id: source.id, version: source.version }] : []
  })
}

/** The only create blockers are an empty selection and a blank name; conflicts do not block. */
export function mergeCreateReason(selectedCount: number, name: string): string | null {
  if (selectedCount === 0) return "请选择至少一个逻辑数据集"
  if (!name.trim()) return "请填写新逻辑数据集名称"
  return null
}

/** Case-insensitive filter used by the source picker. */
export function filterMergeSources(sources: Split[], search: string): Split[] {
  const query = search.trim().toLocaleLowerCase()
  if (!query) return sources
  return sources.filter((source) => source.name.toLocaleLowerCase().includes(query))
}
