import { Table } from "antd"
import { useMemo } from "react"
import { count } from "../../ui/format"
import { beyondLabel, grouped, type Row } from "./classification"

export interface Drill {
  name: string
  match: (row: Row) => boolean
}

const checks = [
  ["至少 100 条", (r: Row) => r.cell.audit?.window.inspected === 100],
  ["编号 1–100", (r: Row) => r.cell.audit?.window.first === 1 && r.cell.audit.window.contiguous === 100],
  ["三信号有值", (r: Row) => r.cell.audit?.window.present === 100],
  ["三信号等长", (r: Row) => r.cell.audit?.window.aligned === 100],
  ["与时间对齐", (r: Row) => r.cell.audit?.window.timed === 100],
] as const

function tally(rows: Row[]) {
  const flags = new Map<string, number>()
  const groups = grouped(rows, (row) => row.cell.group)
  for (const row of rows) for (const label of row.checks.all) flags.set(label, (flags.get(label) ?? 0) + 1)
  return {
    flags: Array.from(flags).sort((a, b) => b[1] - a[1]),
    groups: Array.from(groups, ([group, items]) => ({
      group,
      total: items.length,
      protocol: items.filter((row) => row.checks.protocol.length).length,
      beyond: flagsFor(items, beyondLabel),
      marks: checks.map(([, test]) => items.filter(test).length),
    })),
    complete: rows.filter((row) => row.cell.audit !== null).length,
  }
}
const flagsFor = (rows: Row[], label: string) => rows.reduce((n, row) => n + Number(row.checks.all.includes(label)), 0)

export default function Audits({ rows, onOpen }: { rows: Row[]; onOpen: (d: Drill) => void }) {
  const { flags, groups, complete } = useMemo(() => tally(rows), [rows])
  return (
    <section className="overview-panel">
      <div className="section-heading">
        <h2>标签与协议核验</h2>
        <span className="context">按内容去重 · 每块电池可有多项标记</span>
      </div>
      <div className="axis-tags">
        {flags.map(([label, n]) => (
          <button
            type="button"
            key={label}
            onClick={() => onOpen({ name: label, match: (row) => row.checks.all.includes(label) })}
          >
            {label} <b>{count(n)}</b>
          </button>
        ))}
        {!flags.length && <span>未发现异常标记。</span>}
      </div>
      <div className="section-heading">
        <h2>前 100 条记录核验</h2>
        <span className="context">
          已核验 {count(complete)} / {count(rows.length)} 块 · 三信号为电压、电流和放电容量
        </span>
      </div>
      <div className="check-summary">
        {checks.map(([label, match]) => {
          const n = rows.filter(match).length
          return (
            <button type="button" key={label} onClick={() => onOpen({ name: label, match })}>
              <span>{label}</span>
              <b>{count(n)}</b>
            </button>
          )
        })}
      </div>
      <Table
        rowKey="group"
        size="small"
        dataSource={groups}
        pagination={groups.length <= 10 ? false : { pageSize: 10, showSizeChanger: false }}
        scroll={{ x: 875 }}
        columns={[
          {
            title: "数据来源",
            dataIndex: "group",
            width: 162,
            ellipsis: true,
            render: (v: string) => (
              <button
                className="link"
                type="button"
                onClick={() => onOpen({ name: v, match: (r) => r.cell.group === v })}
              >
                {v}
              </button>
            ),
          },
          { title: "去重电池", dataIndex: "total", align: "right", sorter: (a, b) => a.total - b.total },
          { title: "标签越界", dataIndex: "beyond", align: "right", sorter: (a, b) => a.beyond - b.beyond },
          { title: "协议或 SOC", dataIndex: "protocol", align: "right", sorter: (a, b) => a.protocol - b.protocol },
          ...checks.map(([title], i) => ({ title, key: title, align: "right" as const, dataIndex: ["marks", i] })),
        ]}
      />
      <span className="context">
        表中数字为电池数。寿命标签可能来自更长的实验，超出详细记录时请核对出处。标记不会自动剔除数据。
      </span>
    </section>
  )
}
