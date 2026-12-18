import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Segmented, Spin } from "antd"
import { ArrowRight, Database, FolderOpen, HardDrive, RefreshCw } from "lucide-react"
import { Activity, useEffect, useState } from "react"
import { defaultQuery, type FileQuery, type Source } from "../../../contracts/http/data"
import { type AnalyzedCell, compareLimit } from "../../../contracts/http/observations"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count, dateTime } from "../../ui/format"
import { OverviewStats } from "../overview/OverviewStats"
import { cellsQuery } from "../overview/queries"
import { CompositionPanel } from "./CompositionPanel"
import type { Dimension } from "./flows"
import { InspectionButton, InspectionProgress } from "./Inspection"
import { catalogQuery } from "./queries"
import { totals } from "./summary"
import "../overview/overview.css"

const SourceMatches = feature(() => import("./SourceMatches"))
const Analysis = feature(() => import("../overview/Analysis"))

export type Browse = (options?: Partial<FileQuery>) => void
export type OverviewTab = "summary" | "batteries" | "audit" | "trends"

interface OverviewProps {
  all: boolean
  onScope: (all: boolean) => void
  source: Source
  sources: Source[]
  visible: boolean
  dark: boolean
  onBrowse: (id: string, options: FileQuery) => void
  onPreview: (cell: AnalyzedCell, cycle?: number) => void
}

export function Welcome({
  onRegister,
  onFile,
  onGuide,
}: {
  onRegister: () => void
  onFile: () => void
  onGuide: () => void
}) {
  return (
    <div className="welcome">
      <section>
        <div className="welcome-heading">
          <Database size={29} />
          <h1>开始使用 BatteryLand</h1>
        </div>
        <p>登记服务器目录或上传本机 BatteryLife 文件，即可浏览数据分组、文件和寿命标签。</p>
        <div className="welcome-actions">
          <Button type="primary" icon={<HardDrive size={16} />} onClick={onRegister}>
            添加数据源
          </Button>
          <Button icon={<FolderOpen size={16} />} onClick={onFile}>
            打开本机文本文件
          </Button>
          <Button type="link" onClick={onGuide}>
            查看使用指南
          </Button>
        </div>
        <div className="welcome-guide">
          <h2>如何选择数据目录</h2>
          <p>选择包含各数据分组的上一级目录。寿命标签可选。</p>
          <pre>
            BatteryLife_Processed/{"\n"}├─ CALCE/{"\n"}│ └─ CALCE_CS2_33.pkl{"\n"}└─ Life labels/{"\n"} └─
            CALCE_labels.json
          </pre>
        </div>
        <p className="fine-print">登记后可在概览建立分析索引，查看材料、容量与工况。本机文本仅在浏览器中打开。</p>
      </section>
    </div>
  )
}

export function Overview(props: OverviewProps) {
  return (
    <Activity mode={props.visible ? "visible" : "hidden"}>
      <OverviewBody {...props} />
    </Activity>
  )
}

function OverviewBody({ source, sources, visible, dark, all, onScope, onBrowse, onPreview }: OverviewProps) {
  const { message } = App.useApp()
  const [tab, setTab] = useState<OverviewTab>("summary")
  const [mode, setMode] = useState<Dimension>("labels")
  const [view, setView] = useState("chart")
  const [drill, setDrill] = useState<FileQuery>()
  const [compare, setCompare] = useState<AnalyzedCell[]>([])
  const id = all ? "" : source.id
  const { data, error, isFetching, refetch } = useQuery({ ...catalogQuery(id), enabled: visible })
  const cells = useQuery({ ...cellsQuery(id), enabled: visible && !!data?.reviewed })
  useEffect(() => {
    setCompare((previous) => {
      const keep = previous.filter((cell) => sources.some((s) => s.id === cell.sourceId))
      return previous.length === keep.length ? previous : keep
    })
  }, [sources])
  const summary = totals(data)
  const open = (sourceId: string, query: FileQuery) => {
    setDrill(undefined)
    onBrowse(sourceId, query)
  }
  const browse: Browse = (options) => {
    const query = { ...defaultQuery, ...options }
    if (all) setDrill(query)
    else open(source.id, query)
  }
  const toggle = (cell: AnalyzedCell) => {
    const key = cell.review.digest
    if (compare.some((item) => item.review.digest === key))
      setCompare((items) => items.filter((item) => item.review.digest !== key))
    else if (compare.length >= compareLimit) message.warning(`一次最多对比 ${compareLimit} 块电池。`)
    else setCompare((items) => [...items, cell])
  }
  const refresh = () => {
    void refetch()
    if (data?.reviewed) void cells.refetch()
  }
  return (
    <div className="page overview">
      <div className="page-heading">
        <div className="overview-heading">
          <div className="file-heading">
            <h1>数据概览</h1>
            {sources.length > 1 && (
              <Segmented<"source" | "library">
                size="small"
                value={all ? "library" : "source"}
                options={[
                  { label: "当前数据源", value: "source" },
                  { label: `全部数据源 (${sources.length})`, value: "library" },
                ]}
                onChange={(value) => onScope(value === "library")}
              />
            )}
          </div>
          <div className="context">
            {all
              ? `${sources.length} 个数据源 · 同名文件夹合并统计`
              : `${source.name} · 目录更新于 ${dateTime(source.scannedAt)}`}
          </div>
        </div>
        <div className="file-heading">
          <Button
            type="text"
            icon={<RefreshCw size={15} />}
            aria-label="刷新概览"
            title="刷新统计数据"
            onClick={refresh}
            loading={isFetching || cells.isFetching}
          />
          <InspectionButton
            id={source.id}
            disabled={!summary.files}
            context={{ source, sources: all ? sources : undefined, query: defaultQuery }}
          />
          <Button
            type="primary"
            disabled={!summary.files}
            icon={<ArrowRight size={16} />}
            iconPlacement="end"
            onClick={() => browse()}
          >
            {all ? "按来源选择" : "选择电池"}
          </Button>
        </div>
      </div>
      <InspectionProgress
        id={all ? undefined : source.id}
        onFailed={(sourceId) => open(sourceId, { ...defaultQuery, review: "failed" })}
      />
      {all && sources.some((s) => s.issue) && <Alert type="warning" title="部分来源暂时不可用，保留上次成功的索引。" />}
      {error && <Alert type="error" title={error.message} action={<Button onClick={refresh}>重试</Button>} />}
      {!data && isFetching && (
        <div className="center">
          <Spin />
          正在汇总组成…
        </div>
      )}
      {data && summary.files === 0 && <Alert type="info" title="目录中暂无电池文件。" />}
      {data && summary.files > 0 && (
        <>
          <nav className="overview-tabs" aria-label="数据概览分区">
            {(
              [
                ["summary", "组成与分布"],
                ["batteries", "电池清单"],
                ["audit", "数据核验"],
                ["trends", "多曲线对比"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-current={key === tab ? "page" : undefined}
                onClick={() => setTab(key)}
              >
                {label}
                {key === "trends" && compare.length > 0 && <b>{count(compare.length)}</b>}
              </button>
            ))}
          </nav>
          {tab === "summary" && (
            <OverviewStats
              data={data}
              all={all}
              sources={sources.length}
              onBrowse={browse}
              onCells={() => setTab("batteries")}
              onAudit={() => setTab("audit")}
            />
          )}
          {cells.error && (
            <Alert
              type="error"
              title={cells.error.message}
              action={<Button onClick={() => void cells.refetch()}>重试</Button>}
            />
          )}
          {cells.isLoading ? (
            <div className="analysis-loading">
              <Spin size="small" /> 正在读取分析索引…
            </div>
          ) : (
            <AsyncView label="电池分析">
              <Analysis
                tab={tab}
                data={data}
                cells={cells.data ?? []}
                dark={dark}
                onPreview={onPreview}
                onTab={setTab}
                all={all}
                onBrowse={browse}
                compare={compare}
                onToggle={toggle}
                onAdd={(list) =>
                  setCompare((prev) =>
                    Array.from(new Map([...prev, ...list].map((c) => [c.review.digest, c])).values()).slice(
                      0,
                      compareLimit,
                    ),
                  )
                }
                onClear={() => setCompare([])}
              >
                <CompositionPanel
                  mode={mode}
                  setMode={setMode}
                  view={view}
                  setView={setView}
                  data={data}
                  dark={dark}
                  onBrowse={browse}
                />
              </Analysis>
            </AsyncView>
          )}
        </>
      )}
      {drill && (
        <AsyncView label="匹配来源">
          <SourceMatches sources={sources} query={drill} onBrowse={open} onClose={() => setDrill(undefined)} />
        </AsyncView>
      )}
    </div>
  )
}
