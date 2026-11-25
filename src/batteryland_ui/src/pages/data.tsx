import { DatabaseIcon, WorkflowIcon } from "@primer/octicons-react"
import { Button, SegmentedControl } from "@primer/react"
import { useQuery } from "@tanstack/react-query"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../api/client"
import { useSelection } from "../app/context"
import { BatteryExplorer } from "../components/battery-explorer"
import { PageHeader } from "../components/common"
import { countSelection } from "../lib/selection"
import { SplitWorkspace } from "./splits"

export default function DataPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { value: selection, setValue: setSelection } = useSelection()
  const wizardActive = params.has("create") || params.has("edit")
  const datasetView = location.pathname === "/splits" || params.get("view") === "datasets" || wizardActive
  const sourcesQuery = useQuery({
    queryKey: ["sources"],
    queryFn: ({ signal }) => api.sources(signal),
  })
  const splitsQuery = useQuery({
    queryKey: ["splits-summary"],
    queryFn: ({ signal }) => api.splits({ page: 1, page_size: 1 }, signal),
  })
  const sources = sourcesQuery.data?.items ?? []
  const batteryTotal = sources.reduce((total, source) => total + source.available_battery_count, 0)
  const selectedCount = countSelection(selection, sources)

  if (wizardActive) return <SplitWorkspace />

  function showBatteries() {
    navigate("/data")
  }

  function showDatasets() {
    navigate("/data?view=datasets")
  }

  return (
    <>
      <PageHeader
        title="电池与数据集"
        description="浏览物理数据源中的电池文件，并创建带训练、验证和测试分组的版本化数据集。"
      />
      <div className="data-view-toolbar">
        <SegmentedControl
          aria-label="数据视图"
          onChange={(index) => (index === 0 ? showBatteries() : showDatasets())}
        >
          <SegmentedControl.Button selected={!datasetView} leadingVisual={DatabaseIcon}>
            电池
          </SegmentedControl.Button>
          <SegmentedControl.Button selected={datasetView} leadingVisual={WorkflowIcon}>
            数据集
          </SegmentedControl.Button>
        </SegmentedControl>
        <div className="data-summary">
          <span>
            <strong>{sourcesQuery.data?.total.toLocaleString() ?? "—"}</strong> 个数据来源
          </span>
          <span>
            <strong>{batteryTotal.toLocaleString()}</strong> 个可用电池
          </span>
          <span>
            <strong>{splitsQuery.data?.total.toLocaleString() ?? "—"}</strong> 个数据集
          </span>
        </div>
      </div>
      {datasetView && selectedCount > 0 && (
        <div className="notice data-selection-note" role="status">
          <span>已选择 {selectedCount.toLocaleString()} 个电池。</span>
          <Button
            size="small"
            variant="primary"
            onClick={() => navigate("/data?view=datasets&create=1&from_selection=1")}
          >
            用这些电池创建数据集
          </Button>
        </div>
      )}
      {datasetView ? (
        <SplitWorkspace />
      ) : (
        <BatteryExplorer
          selection={selection}
          setSelection={setSelection}
          allowLogicalDataset={false}
          createSplitPath="/data?view=datasets&create=1&from_selection=1"
        />
      )}
    </>
  )
}
