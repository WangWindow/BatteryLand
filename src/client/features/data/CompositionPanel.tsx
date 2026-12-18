import { Button, Empty, Segmented } from "antd"
import { ChartNoAxesCombined, Table2 } from "lucide-react"
import { useMemo } from "react"
import type { Catalog } from "../../../contracts/http/catalog"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count } from "../../ui/format"
import { type Dimension, dimensions, distribution, maxCategories } from "./flows"
import type { Browse } from "./Overview"
import { totals } from "./summary"

const Composition = feature(() => import("../../charts/Composition"))
const GroupTable = feature(() => import("./GroupTable"))
const FlowTable = feature(() => import("./FlowTable"))

export function CompositionPanel({
  data,
  dark,
  onBrowse,
  mode,
  setMode,
  view,
  setView,
}: {
  data: Catalog
  dark: boolean
  onBrowse: Browse
  mode: Dimension
  view: string
  setMode: (v: Dimension) => void
  setView: (v: string) => void
}) {
  const summary = totals(data)
  const rows = useMemo(() => distribution(data, mode), [data, mode])
  const size = maxCategories(rows)
  const showTable = view === "table" || size > 100
  return (
    <>
      <div className="section-heading">
        <h2>数据组成</h2>
        {size > 100 ? (
          <span className="context">分类较多，已切换为分页表格</span>
        ) : (
          <Segmented
            value={view}
            onChange={setView}
            disabled={!rows.length}
            options={[
              { label: "桑基图", value: "chart", icon: <ChartNoAxesCombined size={14} /> },
              { label: mode === "labels" ? "分组表" : "明细表", value: "table", icon: <Table2 size={14} /> },
            ]}
          />
        )}
      </div>
      <div className="composition-modes">
        <Segmented<Dimension>
          aria-label="分析维度"
          value={mode}
          onChange={setMode}
          options={[
            { value: "labels", label: "文件夹与标签" },
            { value: "material", label: "材料与容量" },
            { value: "protocol", label: "充放电倍率" },
            { value: "conditions", label: "封装与温度" },
          ]}
        />
      </div>
      {mode === "labels" ? (
        <div className="legend">
          <button type="button" onClick={() => onBrowse({ filter: "matched" })}>
            <i className="valid" />
            有效标签 {count(summary.matched)}
          </button>
          <button type="button" onClick={() => onBrowse({ filter: "unmatched" })}>
            <i className="missing" />
            未匹配 {count(summary.files - summary.matched - summary.invalid)}
          </button>
          <button type="button" onClick={() => onBrowse({ filter: "invalid" })}>
            <i className="invalid" />
            值无效 {count(summary.invalid)}
          </button>
        </div>
      ) : (
        data.reviewed > 0 && (
          <div className="legend">
            <span>统计已索引的 {count(data.reviewed)} 个文件，点击节点或连线查看对应电池。</span>
          </div>
        )
      )}
      {!rows.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此范围还没有电芯分析结果，请先建立分析索引。">
          <Button onClick={() => onBrowse({ review: "incomplete" })}>查看未建索引的文件</Button>
        </Empty>
      ) : showTable ? (
        <AsyncView key="table" label="明细表">
          {mode === "labels" ? (
            <GroupTable source={data} onBrowse={onBrowse} />
          ) : (
            <FlowTable rows={rows} mode={mode} onBrowse={onBrowse} />
          )}
        </AsyncView>
      ) : (
        <AsyncView key="chart" label="桑基图">
          {mode !== "labels" && (
            <div className="flow-axes">
              {dimensions[mode].map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          )}
          <div className="composition-scroll">
            <Composition rows={rows} height={Math.max(278, size * 23)} dark={dark} onBrowse={onBrowse} />
          </div>
        </AsyncView>
      )}
      <p className="fine-print">
        {mode === "labels"
          ? "按文件路径计数。点击节点或连线可打开对应目录，标签来自 Life labels。"
          : mode === "conditions"
            ? "最高温度来自电芯记录的有效温度信号。环境设定温度需要核对原始试验说明。未记录的值单独列出。"
            : mode === "protocol"
              ? "倍率来自文件中记录的协议，箭头表示阶段顺序。未记录的倍率不从电流曲线推断。点击连接线可按两端条件打开目录。"
              : "正极材料按常见别名归类。信号质量仅反映当前检查规则，点击连接线可以同时按两端条件查看文件。"}
      </p>
    </>
  )
}
