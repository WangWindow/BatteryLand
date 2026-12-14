import { Folder, Plus } from "lucide-react"
import { Link } from "react-router-dom"
import type { DataSource } from "@/api/types"
import { Empty } from "@/components/common"
import { IndeterminateCheckbox } from "@/components/indeterminate-checkbox"
import { Toolbar } from "@/components/layout"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { type DatasetDescriptionIndex, findDatasetDescription } from "@/lib/dataset-roots"
import type { Selection } from "@/lib/selection"
import { FileGrid } from "./file-grid"
import { FileTile, FolderIcon } from "./file-tile"
import { selectionItemCount } from "./model"

export function FolderTree({
  sources,
  folderSearch,
  onFolderSearchChange,
  selection,
  datasetDescriptions,
  onSetWholeSource,
  onOpenSource,
  createDatasetHref,
}: {
  sources: DataSource[]
  folderSearch: string
  onFolderSearchChange: (value: string) => void
  selection: Selection
  datasetDescriptions?: DatasetDescriptionIndex
  onSetWholeSource: (source: DataSource, checked: boolean) => void
  onOpenSource: (id: string) => void
  createDatasetHref?: string
}) {
  const search = folderSearch.trim().toLocaleLowerCase()
  const filteredSources = sources
    .filter((source) => source.name.toLocaleLowerCase().includes(search))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const nameCounts = new Map<string, number>()
  for (const { name } of sources) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  return (
    <section aria-label="电池文件夹">
      <Toolbar className="border-b border-border bg-muted/30 px-4 py-3">
        <h2 className="mr-auto flex items-center gap-2 text-sm font-medium">
          <Folder className="size-4 text-info" aria-hidden="true" />
          全部文件夹
        </h2>
        <SearchField
          label="搜索电池文件夹"
          className="order-last sm:order-none sm:w-56"
          placeholder="搜索电池文件夹…"
          value={folderSearch}
          onChange={onFolderSearchChange}
        />
        {createDatasetHref && (
          <Button asChild>
            <Link to={createDatasetHref}>
              <Plus data-icon="inline-start" aria-hidden="true" />
              新建数据集
            </Link>
          </Button>
        )}
      </Toolbar>
      {filteredSources.length === 0 ? (
        <div className="p-4">
          <Empty title={sources.length ? "没有匹配的电池文件夹" : "暂无电池文件夹"}>
            {sources.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => onFolderSearchChange("")}>
                清除搜索
              </Button>
            )}
          </Empty>
        </div>
      ) : (
        <FileGrid
          label="全部文件夹"
          onSelect={(ids, checked) => {
            for (const source of filteredSources) {
              if (ids.has(source.id)) onSetWholeSource(source, checked)
            }
          }}
        >
          {filteredSources.map((source) => {
            const selected = selection[source.id]
            const total = source.available_battery_count
            const count = selected ? selectionItemCount(selected, total) : 0
            const duplicate = (nameCounts.get(source.name) ?? 0) > 1
            const name = duplicate ? `${source.name} · ${source.root_alias}` : source.name
            const description = findDatasetDescription(datasetDescriptions, [source.root_alias], source.name)
            return (
              <FileTile
                key={source.id}
                id={total > 0 ? source.id : undefined}
                selected={count > 0}
                checkbox={
                  <IndeterminateCheckbox
                    label={`选择整个 ${name}`}
                    checked={total > 0 && count === total}
                    indeterminate={count > 0 && count < total}
                    disabled={total === 0}
                    onChange={(checked) => onSetWholeSource(source, checked)}
                  />
                }
              >
                <button
                  type="button"
                  aria-label={`打开 ${name}`}
                  title={description ? `${name}：${description}` : name}
                  className="flex w-full flex-col items-center gap-1 rounded-lg px-2 py-3 focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onOpenSource(source.id)}
                >
                  <FolderIcon />
                  <span className="line-clamp-2 text-sm font-medium break-all">{name}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {source.availability !== "available"
                      ? "目录不可用"
                      : count > 0
                        ? `已选 ${count} / ${total}`
                        : `${total.toLocaleString()} 块电池`}
                  </span>
                </button>
              </FileTile>
            )
          })}
        </FileGrid>
      )}
    </section>
  )
}
