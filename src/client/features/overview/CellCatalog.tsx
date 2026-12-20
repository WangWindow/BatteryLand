import { Button, Dropdown, Input, Table } from "antd"
import { ArrowRight, Download, Search, X } from "lucide-react"
import { useMemo, useState } from "react"
import { type AnalyzedCell as Cell, compareLimit } from "../../../contracts/http/observations"
import { count, decimal } from "../../ui/format"
import type { Drill } from "./Audits"
import { CellAudit, type PreviewCell } from "./CellAudit"
import { cellName, type Row } from "./classification"
import { exportManifest } from "./manifest"

export interface CompareActions {
  compare: Cell[]
  onToggle: (cell: Cell) => void
  onPreview: PreviewCell
  onSee: () => void
  onAdd: (cells: Cell[]) => void
}

interface Props extends CompareActions {
  rows: Row[]
  incomplete: boolean
  drill?: Drill
  onBack: () => void
  search: string
  onSearch: (value: string) => void
  audit?: boolean
}

const compareText = new Intl.Collator("zh-CN", { numeric: true })
const numeric = (get: (r: Row) => number | null) => (a: Row, b: Row) => (get(a) ?? -Infinity) - (get(b) ?? -Infinity)

export default function CellCatalog({
  rows,
  compare,
  onToggle,
  onPreview,
  onSee,
  onAdd,
  incomplete,
  drill,
  onBack,
  search,
  onSearch,
  audit,
}: Props) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const picked = new Set(compare.map((c) => c.review.digest))
  const visible = useMemo(() => {
    const key = search.trim().toLowerCase()
    return rows.filter((r) => (!drill || drill.match(r)) && (!key || r.search.includes(key)))
  }, [rows, search, drill])
  const available = visible.filter((r) => r.cell.validPoints && !picked.has(r.digest))
  const add = available.slice(0, compareLimit - picked.size)
  return (
    <section className="overview-panel cell-catalog">
      <div className="section-heading">
        <h2>
          {audit ? "逐块核验" : "电池清单"} · {count(visible.length)}
        </h2>
        <div className="analysis-actions">
          <Input
            aria-label="查找电池"
            placeholder="查找编号、文件或材料"
            allowClear
            value={search}
            onChange={(e) => {
              onSearch(e.target.value)
              setPage(1)
            }}
            prefix={<Search size={14} />}
          />
          <Dropdown
            trigger={["click"]}
            disabled={!visible.length}
            menu={{
              items: [
                { key: "csv", label: "导出 CSV" },
                { key: "json", label: "导出 JSON" },
              ],
              onClick: ({ key }) => exportManifest(visible, key, incomplete),
            }}
          >
            <Button icon={<Download size={15} />}>导出清单</Button>
          </Dropdown>
          {!!add.length && (
            <Button
              onClick={() => onAdd(add.map((r) => r.cell))}
              title={`本次对比最多 ${compareLimit} 块，可跨页、跨来源添加`}
            >
              {available.length === add.length
                ? `全部加入对比 (${count(add.length)})`
                : `加入前 ${count(add.length)} 块对比`}
            </Button>
          )}
          {!!compare.length && (
            <Button type="primary" onClick={onSee} iconPlacement="end" icon={<ArrowRight size={14} />}>
              查看对比 ({compare.length})
            </Button>
          )}
        </div>
      </div>
      {drill && (
        <button className="scope-back" type="button" onClick={onBack}>
          {drill.name}
          <X size={14} /> 返回全部
        </button>
      )}
      <p className="context">
        {available.length > add.length && `最多同时对比 ${compareLimit} 块。`}
        按文件内容去重。展开行可核对充放电协议和原始记录，点击编号查看电池信号。导出包含当前清单全部页。
      </p>
      <Table<Row>
        size="small"
        dataSource={visible}
        rowKey="digest"
        scroll={{ x: 1245 }}
        pagination={{
          current: Math.max(1, Math.min(page, Math.ceil(visible.length / pageSize))),
          pageSize,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100],
          onChange: (p, size) => {
            setPage(p)
            setPageSize(size)
          },
        }}
        expandable={{ expandedRowRender: (row) => <CellAudit row={row} onPreview={onPreview} /> }}
        columns={[
          {
            title: "电池编号",
            width: 205,
            ellipsis: true,
            sorter: (a, b) => compareText.compare(cellName(a.cell), cellName(b.cell)),
            render: (_, { cell }) => (
              <button
                title={`${cell.sourceName} / ${cell.group} / ${cell.name}`}
                className="link cell-name"
                type="button"
                onClick={() => onPreview(cell)}
              >
                {cellName(cell)}
              </button>
            ),
          },
          {
            title: "数据来源",
            width: 116,
            ellipsis: true,
            dataIndex: ["cell", "group"],
            sorter: (a, b) => compareText.compare(a.cell.group, b.cell.group),
          },
          {
            title: "正极",
            width: 86,
            ellipsis: true,
            dataIndex: ["values", "material"],
            sorter: (a, b) => compareText.compare(a.values.material, b.values.material),
          },
          { title: "形态", width: 98, dataIndex: ["values", "form"], ellipsis: true },
          {
            title: "容量 Ah",
            width: 92,
            align: "right",
            sorter: numeric((r) => r.cell.review.profile.metadata.nominalAh),
            render: (_, { cell }) => decimal(cell.review.profile.metadata.nominalAh),
          },
          {
            title: "EOL (圈)",
            width: 82,
            align: "right",
            sorter: numeric((r) => r.cell.cycles),
            render: (_, { cell: c }) => (c.conflicting ? <span className="caution">冲突</span> : decimal(c.cycles)),
          },
          {
            title: "最大编号",
            width: 102,
            align: "right",
            sorter: numeric((r) => r.cell.maxCycle),
            render: (_, { cell }) => decimal(cell.maxCycle),
          },
          {
            title: "有效点 / 记录",
            width: 128,
            align: "right",
            sorter: numeric((r) => r.cell.validPoints),
            render: (_, { cell }) =>
              `${cell.audit ? count(cell.validPoints) : "—"} / ${count(cell.review.profile.quality.cycles)}`,
          },
          {
            title: "核验标记",
            width: 182,
            ellipsis: true,
            sorter: numeric((r) => r.checks.all.length),
            render: (_, { checks }) =>
              checks.all.length ? (
                <span className="caution" title={checks.all.join("、")}>
                  {checks.all[0]}
                  {checks.all.length > 1 && ` +${checks.all.length - 1}`}
                </span>
              ) : (
                "—"
              ),
          },
          {
            title: "退化轨迹",
            fixed: "end",
            width: 102,
            render: (_, { cell, digest }) => (
              <Button
                size="small"
                type={picked.has(digest) ? "primary" : "default"}
                aria-pressed={picked.has(digest)}
                disabled={!picked.has(digest) && (!cell.validPoints || picked.size >= compareLimit)}
                onClick={() => onToggle(cell)}
              >
                {picked.has(digest) ? "移出对比" : cell.validPoints ? "加入对比" : "暂无轨迹"}
              </Button>
            ),
          },
        ]}
      />
    </section>
  )
}
