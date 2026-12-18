import { Empty, Segmented } from "antd"
import { type ReactNode, useMemo, useState } from "react"
import type { Catalog } from "../../../contracts/http/catalog"
import type { AnalyzedCell } from "../../../contracts/http/observations"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import type { Browse, OverviewTab } from "../data/Overview"
import type { Drill } from "./Audits"
import type { CompareActions } from "./CellCatalog"
import Composition, { materialAxes } from "./Composition"
import { classify } from "./classification"
import { OverviewChecks } from "./OverviewStats"

const Audits = feature(() => import("./Audits"))
const CellCatalog = feature(() => import("./CellCatalog"))
const TrajectoryPanel = feature(() => import("./TrajectoryPanel"))

interface Props extends Omit<CompareActions, "onSee"> {
  data: Catalog
  cells: AnalyzedCell[]
  dark: boolean
  all: boolean
  tab: OverviewTab
  onClear: () => void
  onTab: (tab: OverviewTab) => void
  onBrowse: Browse
  children: ReactNode
}

export default function Analysis({
  data,
  cells,
  compare,
  dark,
  all,
  tab,
  onPreview,
  onTab,
  onBrowse,
  onToggle,
  onAdd,
  onClear,
  children,
}: Props) {
  const [search, setSearch] = useState("")
  const [drill, setDrill] = useState<Drill>()
  const [active, setActive] = useState(materialAxes)
  const [scope, setScope] = useState<"cells" | "files">("cells")
  const rows = useMemo(() => cells.map(classify), [cells])
  const selected = useMemo(() => compare.map(classify), [compare])
  const open = (d?: Drill) => {
    setSearch("")
    setDrill(d)
    onTab("batteries")
  }
  const actions: CompareActions = { compare, onPreview, onToggle, onSee: () => onTab("trends"), onAdd }
  const incomplete = !!(data.pending + data.failed + data.outdated) || data.contents !== rows.length
  if (tab === "summary")
    return (
      <>
        <div className="overview-main">
          <section className="overview-panel overview-sankey">
            {rows.length > 0 && (
              <div className="section-heading">
                <h2>电池组成</h2>
                <Segmented<"cells" | "files">
                  aria-label="组成统计口径"
                  value={scope}
                  onChange={setScope}
                  options={[
                    { label: "去重电池", value: "cells" },
                    { label: "全部文件", value: "files" },
                  ]}
                />
              </div>
            )}
            {rows.length && scope === "cells" ? (
              <Composition rows={rows} dark={dark} active={active} onChange={setActive} onChoose={open} />
            ) : (
              children
            )}
          </section>
          <OverviewChecks data={data} all={all} onBrowse={onBrowse} onAudit={() => onTab("audit")} />
        </div>
        {!!rows.length && (
          <AsyncView label="容量退化">
            <TrajectoryPanel summary dark={dark} rows={rows} {...actions} onClear={onClear} onBrowse={() => open()} />
          </AsyncView>
        )}
      </>
    )
  if (tab === "trends" && (selected.length || rows.length))
    return <TrajectoryPanel dark={dark} rows={selected} {...actions} onClear={onClear} onBrowse={() => open()} />
  if (!rows.length)
    return (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请使用上方的建立分析索引，读取电池、工况和循环记录。" />
    )
  return (
    <>
      {incomplete && <p className="context">仅列出成功索引的电池。补齐待处理项后可查看完整核验结果。</p>}
      {tab === "audit" && <Audits rows={rows} onOpen={open} />}
      <CellCatalog
        key={tab + (drill?.name ?? "")}
        audit={tab === "audit"}
        rows={rows}
        {...actions}
        drill={tab === "audit" ? undefined : drill}
        incomplete={incomplete}
        onBack={() => open()}
        search={search}
        onSearch={setSearch}
      />
    </>
  )
}
