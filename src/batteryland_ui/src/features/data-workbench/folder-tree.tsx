import { ChevronRight, Folder, Plus } from "lucide-react"
import { Link } from "react-router-dom"
import type { DataSource } from "@/api/types"
import { Empty } from "@/components/common"
import { IndeterminateCheckbox } from "@/components/indeterminate-checkbox"
import { Toolbar } from "@/components/layout"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import type { DatasetDescriptionIndex } from "@/lib/dataset-roots"
import { findDatasetDescription } from "@/lib/dataset-roots"
import type { Selection } from "@/lib/selection"

/** Folder list of physical dataset sources with whole-folder selection. */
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
  const filteredSources = sources.filter((source) =>
    source.name.toLocaleLowerCase().includes(folderSearch.trim().toLocaleLowerCase()),
  )
  return (
    <section aria-label="物理数据集文件夹">
      <Toolbar className="border-b border-border px-4 py-3">
        <SearchField
          label="搜索物理数据集"
          iconClassName="size-3.5"
          placeholder="搜索数据集文件夹…"
          value={folderSearch}
          onChange={onFolderSearchChange}
        />
        <span className="text-xs text-muted-foreground">打开文件夹浏览电池；勾选可整目录选择。</span>
        {createDatasetHref && (
          <div className="ml-auto">
            <Button asChild>
              <Link to={createDatasetHref}>
                <Plus aria-hidden="true" />
                新建数据集
              </Link>
            </Button>
          </div>
        )}
      </Toolbar>
      {filteredSources.length === 0 ? (
        <div className="p-4">
          <Empty title={sources.length ? "没有匹配的数据集文件夹" : "等待数据目录首次扫描"}>
            {sources.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                后端会在启动后自动扫描配置的数据目录，不需要手动导入。
              </p>
            ) : (
              <Button variant="outline" size="sm" onClick={() => onFolderSearchChange("")}>
                清除搜索
              </Button>
            )}
          </Empty>
        </div>
      ) : (
        <div className="divide-y divide-border">
          {filteredSources.map((source) => {
            const selected = selection[source.id]
            const all = Boolean(selected?.include_all && !selected.excluded_battery_ids?.length)
            const description = findDatasetDescription(datasetDescriptions, [source.root_alias], source.name)
            return (
              <div
                className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                key={source.id}
              >
                <IndeterminateCheckbox
                  label={`选择整个 ${source.name}`}
                  checked={all}
                  indeterminate={Boolean(selected) && !all}
                  disabled={source.available_battery_count === 0}
                  onChange={(checked) => onSetWholeSource(source, checked)}
                />
                <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <button
                  type="button"
                  className="dataset-folder-open group flex min-w-0 flex-1 flex-col items-start text-left"
                  onClick={() => onOpenSource(source.id)}
                >
                  <span className="text-sm font-medium group-hover:text-primary">{source.name}</span>
                  {description && (
                    <span className="line-clamp-1 text-xs text-muted-foreground" title={description}>
                      {description}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {source.available_battery_count.toLocaleString()} 个可用电池
                    {source.dataset_count > 0 && ` · ${source.dataset_count} 个数据集`}
                    {source.battery_count !== source.available_battery_count &&
                      ` · ${source.battery_count - source.available_battery_count} 个已移除`}
                    {source.availability !== "available" && " · 目录不可用"}
                  </span>
                </button>
                {selected && (
                  <span className="hidden text-xs text-muted-foreground sm:inline">
                    {selected.include_all
                      ? "已选择整个文件夹"
                      : `已选 ${selected.battery_ids?.length ?? 0} 项`}
                  </span>
                )}
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
