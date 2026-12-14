import { useQuery } from "@tanstack/react-query"
import { CircleAlert, Folder, Loader2, Workflow } from "lucide-react"
import { useMemo } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { PageHeader, PageShell } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { BatteryExplorer } from "@/features/data-workbench/battery-explorer"
import { useCatalogScan } from "@/features/data-workbench/use-catalog-scan"
import { cn } from "@/lib/utils"
import { api } from "../api/client"
import type { Schema } from "../api/types"
import { useSelection } from "../app/context"
import { ErrorNotice } from "../components/common"
import { DatasetRootWarnings } from "../components/dataset-roots"
import { buildDatasetDescriptionIndex } from "../lib/dataset-roots"
import { qk } from "../lib/query-keys"
import { countSelection } from "../lib/selection"
import { SplitWorkspace } from "./splits"

function ViewSwitch({
  value,
  onChange,
}: {
  value: "batteries" | "datasets"
  onChange: (value: "batteries" | "datasets") => void
}) {
  const options = [
    { value: "batteries" as const, label: "电池", icon: Folder },
    { value: "datasets" as const, label: "数据集划分", icon: Workflow },
  ]
  return (
    <fieldset className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]">
      <legend className="sr-only">数据视图</legend>
      {options.map((option) => {
        const Icon = option.icon
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {option.label}
          </button>
        )
      })}
    </fieldset>
  )
}

/** The shared catalog index line for both tabs; it describes physical files, not analysis indexes. */
function CatalogIndexStatus({
  status,
  syncing,
}: {
  status: Schema["CatalogStatus"] | undefined
  syncing: boolean
}) {
  if (!status) return null
  if (syncing)
    return (
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground" role="status">
        <Loader2 className="mt-0.5 size-3.5 animate-spin" aria-hidden="true" />
        正在更新电池目录…
      </p>
    )
  if (status.state === "failed")
    return (
      <p className="flex items-start gap-1.5 text-xs" role="status">
        <CircleAlert className="mt-0.5 size-3.5 text-destructive" aria-hidden="true" />
        <span className="text-destructive">
          目录更新失败：{status.error ?? "未知错误"}。继续使用上次完成的索引。
        </span>
      </p>
    )
  return null
}

export default function DataPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { value: selection, setValue: setSelection } = useSelection()
  const wizardActive = params.has("create") || params.has("edit")
  const datasetView = location.pathname === "/splits" || params.get("view") === "datasets" || wizardActive
  const scan = useCatalogScan()
  const sourcesQuery = useQuery({
    queryKey: qk.sources(),
    queryFn: ({ signal }) => api.sources(signal),
    enabled: datasetView && !wizardActive && Object.keys(selection).length > 0,
  })
  const rootsQuery = useQuery({
    queryKey: qk.datasetRoots(),
    queryFn: ({ signal }) => api.datasetRoots(signal),
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
  })
  const datasetDescriptions = useMemo(() => buildDatasetDescriptionIndex(rootsQuery.data), [rootsQuery.data])
  const sources = sourcesQuery.data?.items ?? []
  const selectedCount = countSelection(selection, sources)

  if (wizardActive)
    return (
      <PageShell>
        <SplitWorkspace datasetDescriptions={datasetDescriptions} />
      </PageShell>
    )

  return (
    <PageShell>
      <PageHeader
        title="电池与数据集"
        actions={
          <ViewSwitch
            value={datasetView ? "datasets" : "batteries"}
            onChange={(value) => navigate(value === "datasets" ? "/data?view=datasets" : "/data")}
          />
        }
      />
      <ErrorNotice error={scan.scanQuery.error ?? (datasetView && sourcesQuery.error)} />
      <DatasetRootWarnings query={rootsQuery} />
      <CatalogIndexStatus status={scan.scanQuery.data} syncing={scan.isSyncing} />
      {datasetView && selectedCount > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2"
        >
          <span className="text-sm">已选择 {selectedCount.toLocaleString()} 个电池。</span>
          <Button size="sm" onClick={() => navigate("/data?view=datasets&create=1&from_selection=1")}>
            用这些电池创建数据集
          </Button>
        </div>
      )}
      {datasetView ? (
        <SplitWorkspace datasetDescriptions={datasetDescriptions} />
      ) : (
        <BatteryExplorer
          selection={selection}
          setSelection={setSelection}
          allowLogicalDataset={false}
          createSplitPath="/data?view=datasets&create=1&from_selection=1"
          createDatasetHref="/data?view=datasets&create=1"
          datasetDescriptions={datasetDescriptions}
          scan={scan}
        />
      )}
    </PageShell>
  )
}
