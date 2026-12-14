import type { UseQueryResult } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { type DatasetRootInfo, datasetRootName } from "@/lib/dataset-roots"

/** Only surface problems; healthy roots need no dedicated panel. */
export function DatasetRootWarnings({ query }: { query: UseQueryResult<DatasetRootInfo[], Error> }) {
  if (query.error)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
        <span>数据根目录加载失败：{query.error.message}</span>
        <Button variant="link" size="xs" disabled={query.isFetching} onClick={() => void query.refetch()}>
          重试
        </Button>
      </div>
    )
  if (!query.data) return null
  const warnings = query.data.filter((root) => root.descriptor.issues.length)
  const unavailable = !query.data.some((root) => root.availability === "available")
  if (!unavailable && !warnings.length) return null
  return (
    <div className="flex flex-col gap-1 text-xs text-warning">
      {unavailable && (
        <p role="alert">
          <span>数据目录暂不可用</span> ·{" "}
          <Link className="underline" to="/guide/data">
            查看配置说明
          </Link>
        </p>
      )}
      {warnings.map((root) => (
        <details key={root.root_alias}>
          <summary className="cursor-pointer">{datasetRootName(root)} · 描述文件有误</summary>
          {root.descriptor.issues.map((issue) => (
            <p key={`${issue.code}-${issue.path}-${issue.message}`} className="mt-1 break-all">
              {issue.path}：{issue.message}
            </p>
          ))}
        </details>
      ))}
    </div>
  )
}
