import { useQuery } from "@tanstack/react-query"
import { Database, Plus, Workflow } from "lucide-react"
import { useMemo } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { PageHeader, PageShell, Toolbar } from "@/components/layout"
import { NextStepJourney } from "@/components/next-step"
import { Button } from "@/components/ui/button"
import { BatteryExplorer } from "@/features/data-workbench/battery-explorer"
import { cn } from "@/lib/utils"
import { api } from "../api/client"
import { useSelection } from "../app/context"
import { ErrorNotice } from "../components/common"
import { DatasetRootsSection } from "../components/dataset-roots"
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
    { value: "batteries" as const, label: "电池", icon: Database },
    { value: "datasets" as const, label: "数据集", icon: Workflow },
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

export default function DataPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { value: selection, setValue: setSelection } = useSelection()
  const wizardActive = params.has("create") || params.has("edit")
  const datasetView = location.pathname === "/splits" || params.get("view") === "datasets" || wizardActive
  const sourcesQuery = useQuery({
    queryKey: qk.sources(),
    queryFn: ({ signal }) => api.sources(signal),
  })
  const splitsQuery = useQuery({
    queryKey: qk.splitsSummary(),
    queryFn: ({ signal }) => api.splits({ page: 1, page_size: 200 }, signal),
  })
  const rootsQuery = useQuery({
    queryKey: qk.datasetRoots(),
    queryFn: ({ signal }) => api.datasetRoots(signal),
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
  })
  const datasetDescriptions = useMemo(() => buildDatasetDescriptionIndex(rootsQuery.data), [rootsQuery.data])
  const sources = sourcesQuery.data?.items ?? []
  const batteryTotal = sources.reduce((total, source) => total + source.available_battery_count, 0)
  const selectedCount = countSelection(selection, sources)
  const roots = rootsQuery.data ?? []
  const rootsUsable = roots.some((root) => root.availability === "available")
  // The shipped provider splits are read-only baselines; the first-run journey
  // ends when the user saves a dataset of their own (created or imported).
  const savedDatasets = (splitsQuery.data?.items ?? []).filter((item) => item.origin !== "builtin")
  const noSavedDataset = splitsQuery.isSuccess && !splitsQuery.isFetching && savedDatasets.length === 0
  const showJourney = noSavedDataset && !rootsQuery.isPending

  if (wizardActive)
    return (
      <PageShell>
        <SplitWorkspace datasetDescriptions={datasetDescriptions} />
      </PageShell>
    )

  function showBatteries() {
    navigate("/data")
  }

  function showDatasets() {
    navigate("/data?view=datasets")
  }

  return (
    <PageShell>
      <PageHeader
        title="电池与数据集"
        description="浏览电池文件，管理带训练/验证/测试分组的版本化数据集。"
        actions={
          <Button asChild>
            <Link to="/data?view=datasets&create=1">
              <Plus aria-hidden="true" />
              新建数据集
            </Link>
          </Button>
        }
      />
      <Toolbar className="justify-between">
        <ViewSwitch
          value={datasetView ? "datasets" : "batteries"}
          onChange={(value) => {
            if (value === "datasets") showDatasets()
            else showBatteries()
          }}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            <strong className="font-medium text-foreground tabular-nums">
              {sourcesQuery.data?.total.toLocaleString() ?? "—"}
            </strong>{" "}
            个数据来源
          </span>
          <span>
            <strong className="font-medium text-foreground tabular-nums">
              {sourcesQuery.isPending ? "—" : batteryTotal.toLocaleString()}
            </strong>{" "}
            个可用电池
          </span>
          <span>
            <strong className="font-medium text-foreground tabular-nums">
              {splitsQuery.data?.total.toLocaleString() ?? "—"}
            </strong>{" "}
            个数据集
          </span>
        </div>
      </Toolbar>
      <ErrorNotice error={datasetView ? (sourcesQuery.error ?? splitsQuery.error) : splitsQuery.error} />
      {showJourney &&
        (rootsUsable ? (
          <NextStepJourney
            title="开始使用"
            caption="按顺序完成，即可开始训练"
            steps={[
              { label: "数据目录已配置", detail: "已找到可用电池文件", status: "done" },
              { label: "选择电池并创建数据集", detail: "分配训练、验证和测试数据", status: "current" },
              { label: "新建实验", detail: "保存数据集后即可继续", status: "upcoming" },
            ]}
            reason="选择电池并设置训练、验证和测试分组。"
            actions={
              <>
                <Button asChild size="sm">
                  <a href="#battery-catalog">选择电池</a>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <Link to="/data?view=datasets&create=1">新建数据集</Link>
                </Button>
              </>
            }
          />
        ) : (
          <NextStepJourney
            title="开始使用"
            caption="按顺序完成，即可开始训练"
            steps={[
              { label: "配置数据目录", status: "current" },
              { label: "选择电池并创建数据集", status: "upcoming" },
              { label: "新建实验", status: "upcoming" },
            ]}
            reason={
              <>
                <strong className="font-medium text-foreground">数据目录暂不可用</strong> ·
                数据目录由服务器管理员配置；配置完成后平台会自动扫描。
              </>
            }
            actions={
              <Button asChild size="sm">
                <Link to="/guide/start">查看配置说明</Link>
              </Button>
            }
          />
        ))}
      <DatasetRootsSection query={rootsQuery} />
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
          datasetDescriptions={datasetDescriptions}
        />
      )}
    </PageShell>
  )
}
