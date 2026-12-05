import type { Schema } from "../api/types"

export type DatasetRootInfo = Schema["DatasetRootInfo"]

/** Dataset descriptions keyed by root alias, then by dataset folder name. */
export type DatasetDescriptionIndex = Map<string, Map<string, string>>

/** The descriptor name wins; otherwise the last segment of the root path is shown. */
export function datasetRootName(root: DatasetRootInfo): string {
  const name = root.descriptor.name?.trim()
  if (name) return name
  return root.path.split(/[\\/]/).filter(Boolean).at(-1) ?? root.path
}

/** Index the descriptions an administrator attached to dataset folders. */
export function buildDatasetDescriptionIndex(roots: DatasetRootInfo[] | undefined): DatasetDescriptionIndex {
  const index: DatasetDescriptionIndex = new Map()
  for (const root of roots ?? []) {
    const entries = new Map<string, string>()
    for (const dataset of root.descriptor.datasets) {
      const description = dataset.description?.trim()
      if (description) entries.set(dataset.name, description)
    }
    if (entries.size) index.set(root.root_alias, entries)
  }
  return index
}

/** Look up a dataset description within the roots that contributed datasets. */
export function findDatasetDescription(
  index: DatasetDescriptionIndex | undefined,
  rootAliases: readonly string[],
  datasetName: string,
): string | undefined {
  if (!index) return undefined
  const name = datasetName.trim()
  for (const alias of rootAliases) {
    const description = index.get(alias)?.get(name)
    if (description) return description
  }
  return undefined
}
