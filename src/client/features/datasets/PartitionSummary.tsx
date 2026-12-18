import { Drawer, Segmented, Table } from "antd"
import { useState } from "react"
import { type Role, type RoleCounts, roles } from "../../../contracts/http/datasets"
import { count } from "../../ui/format"
import { AttributeStats, type Scope } from "./AttributeStats"
import { roleLabels } from "./labels"
import { type Row, statistics } from "./members"

export function RoleSummary({
  counts,
  value,
  limit,
  onPick,
}: {
  counts: RoleCounts
  value: string
  limit: number
  onPick: (role: Role | "all" | "limiting") => void
}) {
  const included = counts.train + counts.validation + counts.test
  return (
    <div className="role-summary">
      <div className="role-distribution" aria-hidden="true">
        {roles.map((role) => (
          <span className={`fill-${role}`} style={{ flexGrow: counts[role] }} key={role} />
        ))}
      </div>
      <div className="role-counts">
        {roles.map((role) => (
          <button
            key={role}
            type="button"
            aria-pressed={role === value}
            onClick={() => onPick(role === value ? "all" : role)}
          >
            <i className={`fill-${role}`} />
            {role === "excluded" ? "未纳入" : roleLabels[role]} <b>{count(counts[role])}</b>
            {role !== "excluded" && included > 0 && (
              <small>{Number(((100 * counts[role]) / included).toFixed(1))}%</small>
            )}
          </button>
        ))}
        {Number.isFinite(limit) && (
          <button
            type="button"
            className="link"
            title="根据全部纳入电芯的记录数、已知 EOL 与已检查的原始编号估算。点击筛出限制窗口的电芯。"
            aria-pressed={value === "limiting"}
            onClick={() => onPick(value === "limiting" ? "all" : "limiting")}
          >
            数据窗口上限 {count(limit)} 条
          </button>
        )}
        <div className="spacer" />
        <span className="context">共纳入 {count(included)} 块 · 占比按纳入项计算</span>
      </div>
    </div>
  )
}

export function GroupStats({
  version,
  rows,
  scope,
  onChange,
  onClose,
}: {
  version: string
  rows: Row[]
  scope: Scope
  onChange: (scope: Scope) => void
  onClose: () => void
}) {
  const [by, setBy] = useState<"group" | "material">("group")
  return (
    <Drawer open title="划分统计" onClose={onClose} size="min(815px,96vw)">
      <AttributeStats version={version} rows={rows} scope={scope} onChange={onChange} />
      <h3>各组分布对比</h3>
      <Segmented
        value={by}
        onChange={setBy}
        options={[
          { label: "数据分组", value: "group" },
          { label: "正极材料", value: "material" },
        ]}
      />
      <p className="fine-print">按文件计数。每组最多纳入一份相同身份的电芯。可检查验证和测试样本是否覆盖各个来源。</p>
      <Table<RoleCounts & { name: string }>
        size="small"
        rowKey="name"
        dataSource={statistics(rows, by)}
        pagination={{ pageSize: 25, showSizeChanger: false, hideOnSinglePage: true }}
        scroll={{ x: 450 }}
        columns={[
          { title: by === "group" ? "分组" : "材料", dataIndex: "name", width: "36%" },
          ...roles.map((role) => ({
            title: role === "excluded" ? "未纳入" : roleLabels[role],
            dataIndex: role,
            align: "right" as const,
            render: count,
            sorter: (a: RoleCounts, b: RoleCounts) => a[role] - b[role],
          })),
        ]}
      />
    </Drawer>
  )
}
