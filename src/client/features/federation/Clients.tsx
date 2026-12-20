import { Button, Input, Select, Table } from "antd"
import { Plus, Trash2 } from "lucide-react"
import { clientCounts } from "../../../contracts/compute/federation"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { Partition } from "../../../contracts/http/experiments"
import { clientLimit } from "../../../contracts/http/federation"
import { count } from "../../ui/format"
import { skippedHint } from "../experiments/eligibility"
import type { Change } from "../experiments/yaml"
import type { ClientInput } from "./plan"

interface Props {
  clients: ClientInput[]
  options: Partition[]
  cutoff?: number
  disabled: boolean
  patch: (change: Change) => void
  onBrowse: (version?: string, split?: string) => void
}

export function Clients({ clients, options, cutoff, disabled, patch, onBrowse }: Props) {
  const parts = new Map(options.map((part) => [part.binding, part]))
  const rows = clients.map((client, index) => ({ ...client, index, part: parts.get(client.dataset) }))
  const chosen = new Set(clients.map((client) => client.dataset))
  const totals = clientCounts(rows.flatMap((r) => (r.part ? [r.part] : [])))
  const path = "mate.federation.clients"
  return (
    <section>
      <div className="experiment-row">
        <h2>客户端</h2>
        <span className="context">
          训练 {count(totals.train)} · 验证 {count(totals.validation)} · 测试 {count(totals.test)}
        </span>
        <span className="spacer" />
        <button type="button" className="link" onClick={() => onBrowse()}>
          管理划分
        </button>
        <Button
          icon={<Plus size={14} />}
          size="small"
          disabled={disabled || clients.length >= clientLimit}
          onClick={() => patch([`${path}.${clients.length}`, { dataset: "" }])}
        >
          添加客户端
        </Button>
      </div>
      <Table
        rowKey="index"
        size="small"
        pagination={false}
        scroll={{ x: 720 }}
        dataSource={rows}
        columns={[
          {
            title: "客户端",
            width: 160,
            render: (_, row) => (
              <div className="client-name">
                <span>C{row.index + 1}</span>
                <Input
                  size="small"
                  disabled={disabled}
                  maxLength={64}
                  value={row.name}
                  aria-label={`客户端 ${row.index + 1} 名称`}
                  placeholder="名称（可选）"
                  onChange={(e) => patch([`${path}.${row.index}.name`, e.target.value])}
                />
              </div>
            ),
          },
          {
            title: "数据划分",
            render: (_, row) => (
              <>
                <Select<string>
                  size="small"
                  style={{ width: "100%" }}
                  disabled={disabled}
                  aria-label={`客户端 ${row.index + 1} 数据划分`}
                  placeholder="选择含训练电芯的划分"
                  showSearch={{ optionFilterProp: "label" }}
                  value={row.dataset || undefined}
                  options={options.map((part) => ({
                    label: partitionLabel(part),
                    value: part.binding,
                    disabled: !part.counts.train || (chosen.has(part.binding) && part.binding !== row.dataset),
                  }))}
                  onChange={(dataset) => patch([`${path}.${row.index}.dataset`, dataset])}
                />
                {row.part && cutoff && <div className="caution">{skippedHint(row.part, cutoff)}</div>}
              </>
            ),
          },
          ...(["train", "validation", "test"] as const).map((group) => ({
            title: { train: "训练", validation: "验证", test: "测试" }[group],
            width: 62,
            align: "right" as const,
            render: (_: unknown, row: (typeof rows)[number]) => (row.part ? count(row.part.counts[group]) : "—"),
          })),
          {
            title: "操作",
            width: 95,
            render: (_, row) => (
              <div className="client-name">
                <Button
                  size="small"
                  type="link"
                  disabled={!row.part}
                  onClick={() => row.part && onBrowse(row.part.versionId, row.part.id)}
                >
                  成员
                </Button>
                <Button
                  type="text"
                  size="small"
                  aria-label={`移除客户端 ${row.index + 1}`}
                  disabled={disabled || clients.length <= 2}
                  icon={<Trash2 size={14} />}
                  onClick={() => patch([`${path}.${row.index}`, undefined])}
                />
              </div>
            ),
          },
        ]}
      />
    </section>
  )
}
