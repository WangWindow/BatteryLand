import { Table, type TableProps } from "antd"
import type { Difference, Distribution } from "../../../contracts/http/transfer"

const decimals = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 5 })
function fmt(value: number | null) {
  return value === null ? "—" : decimals.format(value)
}
function distribution(value: Distribution, n: number) {
  const missing = n - value.valid
  return (
    <>
      <div>
        {fmt(value.median)}{" "}
        {value.valid > 0 && (
          <span className="context">
            （{fmt(value.low)} – {fmt(value.high)}）
          </span>
        )}
      </div>
      <div className="context">
        {value.valid} 块 · 缺失 {n ? fmt((missing * 100) / n) : "—"}%
      </div>
    </>
  )
}

function Histogram({ item }: { item: Difference }) {
  if (!item.bounds) return <>—</>
  const [min, max] = item.bounds
  const bins = item.source.histogram.length
  const height = (v: number, n: number) => Math.round((v / Math.max(n, 1)) * 26)
  return (
    <div className="histogram">
      {item.source.histogram.map((v, i) => {
        const b = item.target.histogram[i] ?? 0
        const x = min + ((max - min) * i) / bins
        const end = min + ((max - min) * (i + 1)) / bins
        return (
          <div key={x} title={`${fmt(x)} – ${fmt(end)} · 源域 ${v} 块，目标域 ${b} 块`}>
            <span style={{ height: height(v, item.source.valid) }} />
            <span style={{ height: height(b, item.target.valid) }} />
          </div>
        )
      })}
    </div>
  )
}

export function Differences({ items, source, target }: { items: Difference[]; source: number; target: number }) {
  const columns: TableProps<Difference>["columns"] = [
    { title: "指标", dataIndex: "name", width: 150 },
    { title: "源域中位数（范围）", width: 175, render: (_, row) => distribution(row.source, source) },
    { title: "目标域中位数（范围）", width: 175, render: (_, row) => distribution(row.target, target) },
    { title: "相对频率", width: 154, render: (_, row) => <Histogram item={row} /> },
    {
      title: "KS 距离",
      dataIndex: "distance",
      width: 88,
      align: "right",
      render: fmt,
      sorter: (a, b) => (a.distance ?? -1) - (b.distance ?? -1),
    },
  ]
  return (
    <>
      <Table size="small" dataSource={items} columns={columns} pagination={false} rowKey="name" scroll={{ x: 742 }} />
      <p className="fine-print">
        每项使用两域共同的取值范围分箱，柱高为域内有效样本占比。蓝色为源域，绿色为目标域。KS
        距离是两组经验累积分布的最大差值，范围 0 至 1，越大表示这项分布差异越明显。此处仅作描述，不作显著性推断。
      </p>
    </>
  )
}
