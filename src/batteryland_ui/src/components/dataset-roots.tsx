import type { UseQueryResult } from "@tanstack/react-query"
import { Loader2, TriangleAlert } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { Schema } from "../api/types"
import { type DatasetRootInfo, datasetRootName } from "../lib/dataset-roots"

const DESCRIPTION_FILE = "batteryland.datasets.json"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function DescriptorIssues({ issues }: { issues: Schema["DescriptorIssueInfo"][] }) {
  return (
    <div role="alert" className="mt-2 rounded-md border border-warning/30 bg-warning/5 px-2.5 py-2 text-xs">
      <p className="flex items-center gap-1.5 font-medium text-warning">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
        {DESCRIPTION_FILE} 需要修正
      </p>
      <ul className="mt-1 space-y-1 text-muted-foreground">
        {issues.map((issue) => (
          <li key={`${issue.code}-${issue.path}-${issue.message}`} className="flex flex-wrap gap-x-1.5">
            <span>{issue.message}</span>
            <span aria-hidden="true">·</span>
            <code className="font-mono text-[11px] break-all text-foreground/80">{issue.path}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

function DatasetRootRow({ root }: { root: DatasetRootInfo }) {
  const descriptor = root.descriptor
  const available = root.availability === "available"
  const descriptionLine = [
    descriptor.description?.trim(),
    descriptor.owner?.trim() ? `负责人：${descriptor.owner.trim()}` : null,
    descriptor.version?.trim() ? `版本：${descriptor.version.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium">{datasetRootName(root)}</span>
        <span className="font-mono text-[11px] break-all text-muted-foreground">{root.path}</span>
        <span className={cn("ml-auto text-xs", available ? "text-muted-foreground" : "text-warning")}>
          {available ? "可用" : "不可用"}
        </span>
      </div>
      {descriptor.present ? (
        <>
          {descriptionLine && <p className="mt-1 text-xs text-muted-foreground">{descriptionLine}</p>}
          {descriptor.issues.length > 0 && <DescriptorIssues issues={descriptor.issues} />}
        </>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          描述文件是可选的：在根目录放一个 <code className="font-mono text-[11px]">{DESCRIPTION_FILE}</code>{" "}
          可以说明数据，没有它时按默认目录读取。
          <Link
            to="/guide#电池与数据集"
            className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
          >
            查看说明
          </Link>
        </p>
      )}
    </li>
  )
}

/** Compact overview of the configured dataset roots and their optional descriptor. */
export function DatasetRootsSection({ query }: { query: UseQueryResult<DatasetRootInfo[], unknown> }) {
  const roots = query.data ?? []
  if (!query.error && roots.length === 0) return null
  return (
    <section
      aria-labelledby="dataset-roots-title"
      className="mt-4 overflow-hidden rounded-lg border border-border"
    >
      <h2
        id="dataset-roots-title"
        className="border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground"
      >
        数据根目录
      </h2>
      {Boolean(query.error) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs">
          <span className="text-destructive">数据根目录加载失败：{errorMessage(query.error)}</span>
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching && <Loader2 className="animate-spin" aria-hidden="true" />}
            重试
          </Button>
        </div>
      )}
      {roots.length > 0 && (
        <ul className="divide-y divide-border">
          {roots.map((root) => (
            <DatasetRootRow key={root.root_alias} root={root} />
          ))}
        </ul>
      )}
    </section>
  )
}
