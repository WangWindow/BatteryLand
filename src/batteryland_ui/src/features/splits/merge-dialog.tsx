import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useMemo, useState } from "react"
import { api } from "@/api/client"
import type { Split } from "@/api/types"
import { ErrorNotice, Loading, Modal } from "@/components/common"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { partitions, partLabel } from "@/lib/format"
import { qk } from "@/lib/query-keys"
import { useDebouncedValue } from "@/lib/use-debounced-value"
import { filterMergeSources, mergeCreateReason, mergeSourceRefs, toggleMergeSource } from "./merge-model"
import { SplitReadinessAlert } from "./readiness"

/** Merge several logical datasets by combining their saved partitions. */
export function MergeDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (split: Split) => void
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [name, setName] = useState("")
  const [search, setSearch] = useState("")
  const sourcesQuery = useQuery({
    queryKey: qk.splitMergeSources(),
    queryFn: ({ signal }) => api.splits({ page: 1, page_size: 200 }, signal),
  })
  const sources = sourcesQuery.data?.items ?? []
  const visibleSources = filterMergeSources(sources, search)
  const selectedSources = useMemo(() => mergeSourceRefs(sources, selectedIds), [sources, selectedIds])
  const debouncedSources = useDebouncedValue(selectedSources, 300)
  const previewKey = JSON.stringify(debouncedSources)
  const previewQuery = useQuery({
    queryKey: qk.splitMergePreview(previewKey),
    queryFn: ({ signal }) => api.previewSplitMerge({ sources: debouncedSources }, signal),
    enabled: debouncedSources.length > 0,
  })
  const preview = debouncedSources.length > 0 ? previewQuery.data : undefined
  const createReason = mergeCreateReason(selectedSources.length, name)
  const save = useMutation({
    mutationFn: () => api.mergeSplits({ sources: selectedSources, name: name.trim() }),
    onSuccess: onCreated,
  })
  const canCreate = !createReason && !save.isPending

  return (
    <Modal
      title="合并数据集划分"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="mr-auto self-center text-xs text-muted-foreground" role="status">
            {createReason}
          </span>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button disabled={!canCreate} title={createReason ?? undefined} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            合并并创建划分
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">
        选择几个数据集划分，把它们各自的训练、验证和测试成员合并成一个新的数据集划分。
      </p>
      <section className="flex flex-col gap-2" aria-labelledby="merge-sources-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="merge-sources-title" className="text-sm font-semibold">
            选择数据集划分
          </h3>
          <span className="text-xs text-muted-foreground">
            训练 / 验证 / 测试 · 已选 {selectedIds.length} 个
          </span>
        </div>
        <SearchField
          label="搜索可合并的数据集划分"
          iconClassName="size-3.5"
          placeholder="搜索数据集划分名称…"
          value={search}
          onChange={setSearch}
          className="max-w-sm"
        />
        <ErrorNotice error={sourcesQuery.error} />
        {sourcesQuery.isPending ? (
          <Loading label="正在加载数据集划分" />
        ) : (
          <div className="max-h-60 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {visibleSources.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                {sources.length ? "没有匹配的数据集划分" : "还没有可合并的数据集划分"}
              </p>
            ) : (
              visibleSources.map((source) => (
                <div
                  key={source.id}
                  className="flex items-center gap-2.5 px-3 py-2 transition-colors hover:bg-muted/40"
                >
                  <Checkbox
                    id={`merge-source-${source.id}`}
                    aria-label={`合并 ${source.name} v${source.version}`}
                    checked={selectedIds.includes(source.id)}
                    onChange={() => setSelectedIds((current) => toggleMergeSource(current, source.id))}
                  />
                  <label
                    htmlFor={`merge-source-${source.id}`}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{source.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">v{source.version}</span>
                    <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                      {source.counts.train} / {source.counts.val} / {source.counts.test}
                    </span>
                  </label>
                </div>
              ))
            )}
          </div>
        )}
      </section>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="merge-dataset-name" className="text-sm font-medium">
          新数据集划分名称
        </label>
        <Input
          id="merge-dataset-name"
          aria-label="新数据集划分名称"
          className="max-w-md"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {selectedIds.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="merge-preview-title">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="merge-preview-title" className="text-sm font-semibold">
              合并预览
            </h3>
            <span className="text-xs text-muted-foreground">已按跨分组冲突规则去重</span>
          </div>
          <div className="rounded-lg border border-border bg-card p-3">
            {previewQuery.isPending ? (
              <Loading label="正在计算合并预览" />
            ) : preview ? (
              <>
                <section className="grid grid-cols-3 gap-2.5" aria-label="合并后的分组数量">
                  {partitions.map((partition) => (
                    <div key={partition} className="rounded-md bg-muted px-2.5 py-2">
                      <p className="text-xs text-muted-foreground">{partLabel[partition]}</p>
                      <p className="mt-0.5 text-xl leading-tight font-semibold tabular-nums">
                        {preview.counts[partition].toLocaleString()}
                      </p>
                    </div>
                  ))}
                </section>
                {preview.conflicts.length > 0 && (
                  <div
                    role="alert"
                    aria-live="polite"
                    className="mt-3 overflow-hidden rounded-lg border border-warning/30 bg-warning/10"
                  >
                    <p className="border-b border-warning/20 px-3 py-2 text-xs font-semibold text-warning">
                      有 {preview.conflicts.length} 块电池同时出现在不同分组，已放入训练集
                    </p>
                    <div className="divide-y divide-warning/20">
                      {preview.conflicts.map((conflict) => (
                        <div
                          key={conflict.battery_id}
                          className="grid gap-x-3 gap-y-1 px-3 py-2 text-xs sm:grid-cols-[minmax(120px,1fr)_minmax(70px,auto)_minmax(0,2fr)_auto]"
                        >
                          <code className="font-mono text-[11px] break-all" title={conflict.file_name}>
                            {conflict.file_name}
                          </code>
                          <span className="text-muted-foreground">{conflict.source_name}</span>
                          <div className="flex flex-col gap-0.5 text-muted-foreground">
                            {conflict.sources.map((source) => (
                              <span key={`${source.id}-${source.partition}`}>
                                {partLabel[source.partition]} · {source.name} v{source.version}
                              </span>
                            ))}
                          </div>
                          <span className="font-medium text-foreground">合并至训练集</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="mt-3">
                  <SplitReadinessAlert
                    executionReady={preview.execution_ready}
                    resolution={preview.resolution}
                  />
                </div>
              </>
            ) : (
              <ErrorNotice error={previewQuery.error} />
            )}
          </div>
        </section>
      )}
      <ErrorNotice error={save.error} />
    </Modal>
  )
}
