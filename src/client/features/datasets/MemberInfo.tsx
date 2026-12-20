import { Button, Drawer } from "antd"
import { FolderSearch } from "lucide-react"
import { count } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { quantity } from "../data/measurements"
import { reasons, relativePath, roleLabels, states } from "./labels"
import type { Row } from "./members"

export function MemberInfo({
  row,
  rows,
  onLocate,
  onClose,
}: {
  row: Row
  rows: Row[]
  onLocate: (row: Row) => void
  onClose: () => void
}) {
  const family = rows.filter((item) => item.assignment.groupKey === row.assignment.groupKey)
  const { role, reason } = row.assignment
  return (
    <Drawer
      title="成员与标签"
      open
      onClose={onClose}
      size="min(465px,96vw)"
      extra={
        <Button
          icon={<FolderSearch size={15} />}
          disabled={row.state === "removed"}
          onClick={() => {
            onClose()
            onLocate(row)
          }}
        >
          定位当前文件
        </Button>
      }
    >
      <h2 className="filename">{relativePath(row)}</h2>
      <dl className="metadata">
        <dt>划分用途</dt>
        <dd>
          {roleLabels[role]} · {reasons[reason]}
        </dd>
        <dt>当前状态</dt>
        <dd>{states[row.state]}</dd>
        <dt>电芯编号</dt>
        <dd>{row.cellId ?? "未记录"}</dd>
        <dt>正极材料</dt>
        <dd>{row.material}</dd>
        <dt>标称容量</dt>
        <dd>{quantity(row.nominalAh, "Ah")}</dd>
        <dt>EOL</dt>
        <dd>{row.cycles === null ? "无有效标签" : `${count(row.cycles)} 圈`}</dd>
        <dt>标签原值</dt>
        <dd>{row.rawLabel ?? "—"}</dd>
        <dt>标签文件</dt>
        <dd>{row.labelFile ? `Life labels/${row.labelFile}` : "—"}</dd>
        <dt>匹配键</dt>
        <dd>{row.labelKey ?? "—"}</dd>
        <dt>循环记录</dt>
        <dd>
          {count(row.records)} 条 · {count(row.points)} 个采样点
        </dd>
        {row.rawLimit !== null && (
          <>
            <dt>原始循环号</dt>
            <dd className="caution">第 {count(row.rawLimit + 1)} 条记录已达到 EOL，请核对原始编号。</dd>
          </>
        )}
        <dt>信号质量</dt>
        <dd>{row.problems ? `${row.problems} 项待复核` : "未发现问题"}</dd>
        <dt>SHA-256</dt>
        <dd>
          <TechnicalValue value={row.digest} />
        </dd>
      </dl>
      {family.length > 1 && (
        <>
          <h2>关联文件 · {family.length}</h2>
          <p className="fine-print">
            内容、编号或文件名相同的文件归入同一身份组，包含间接关联。同组最多纳入一份，保留各自的标签。
          </p>
          {family.map((item) => (
            <div key={item.id} className="related-member">
              <strong>{relativePath(item)}</strong>
              <p>
                {roleLabels[item.assignment.role]} · {item.cycles ?? "无有效标签"}
                {item.cycles ? " 圈" : ""} · {item.digest === row.digest ? "内容相同" : "内容不同"}
              </p>
            </div>
          ))}
        </>
      )}
    </Drawer>
  )
}
