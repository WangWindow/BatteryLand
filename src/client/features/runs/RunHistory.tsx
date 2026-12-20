import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Drawer, Input, Table, type TableProps, Tag } from "antd"
import { Search } from "lucide-react"
import { useEffect, useState } from "react"
import { aggregation } from "../../../contracts/compute/federation"
import { partitionLabel } from "../../../contracts/http/datasets"
import { evaluationLabel, evaluationRole } from "../../../contracts/http/experiments"
import type { Run } from "../../../contracts/http/runs"
import { count, dateTime } from "../../ui/format"
import { runScore } from "../../ui/metrics"
import { queueQuery, stateNames } from "./queries"

interface Props {
  experiment?: { id: string; name: string }
  primary?: Run
  initial: Run[]
  onClose: () => void
  onOpen: (id: string) => void
  onCompare: (ids: string[]) => void
}

const maxPeers = 5
export function RunHistory({ experiment, primary, initial, onClose, onOpen, onCompare }: Props) {
  const [filter, setFilter] = useState({ page: 1, search: "", compatible: true })
  const [input, setInput] = useState("")
  const [peers, setPeers] = useState(initial)
  const { page, search, compatible } = filter
  useEffect(() => {
    if (input.trim() === search) return
    const timer = window.setTimeout(() => setFilter((f) => ({ ...f, page: 1, search: input.trim() })), 220)
    return () => window.clearTimeout(timer)
  }, [input, search])

  const { data, isFetching, error } = useQuery(
    queueQuery(page, experiment?.id ?? "", {
      completed: !!primary,
      compatibleWith: compatible ? primary?.id : undefined,
      search,
    }),
  )
  const selected = peers.map((r) => r.id)
  const remove = (id: string) => setPeers((items) => items.filter((r) => r.id !== id))
  const disabled = (run: Run) => run.id === primary?.id || (!selected.includes(run.id) && peers.length >= maxPeers)
  const toggle = (run: Run) => {
    if (!primary) return onOpen(run.id)
    if (selected.includes(run.id)) return remove(run.id)
    if (!disabled(run)) setPeers((items) => [...items, run])
  }
  const columns: TableProps<Run>["columns"] = [
    {
      title: "运行",
      width: 74,
      render: (_, r) => (
        <button type="button" className="link" disabled={disabled(r)} onClick={() => toggle(r)}>
          R{r.number}
        </button>
      ),
    },
    {
      title: "实验",
      width: 245,
      ellipsis: true,
      render: (_, r) => (
        <button type="button" className="link truncate" title={r.name} disabled={disabled(r)} onClick={() => toggle(r)}>
          {r.name} · 修订 {r.revision}
        </button>
      ),
    },
    { title: "模型", width: 126, render: (_, r) => r.config.model },
    {
      title: "数据集与划分",
      width: 230,
      ellipsis: true,
      render: (_, r) =>
        r.clients.length ? (
          <span title={r.clients.map((p) => partitionLabel(p)).join("\n")}>
            {aggregation(r.config)} · {r.clients.length} 个客户端
          </span>
        ) : (
          partitionLabel(r)
        ),
    },
    {
      title: "评估组",
      width: 95,
      align: "right",
      render: (_, r) => {
        const n = r.counts[evaluationRole(r.config)]
        return n ? `${evaluationLabel(r.config)} ${count(n)}` : "—"
      },
    },
    primary
      ? {
          title: "条件",
          width: 90,
          render: (_, r) =>
            r.id === primary.id ? (
              "当前运行"
            ) : r.testKey === primary.testKey ? (
              <span className="positive">一致</span>
            ) : (
              <span className="caution">不同</span>
            ),
        }
      : {
          title: "状态",
          width: 80,
          render: (_, r) => (
            <span className={r.state === "failed" ? "negative" : r.state === "succeeded" ? "positive" : ""}>
              {stateNames[r.state]}
            </span>
          ),
        },
    { title: "评估指标", width: 158, align: "right", render: (_, r) => runScore(r) ?? "—" },
    { title: "提交时间", width: 153, render: (_, r) => dateTime(r.createdAt) },
  ]
  return (
    <Drawer
      open
      onClose={onClose}
      title={
        primary ? `选择对照运行 · 当前 R${primary.number}` : experiment ? `运行记录 · ${experiment.name}` : "运行记录"
      }
      size="min(1150px,98vw)"
      extra={
        primary && (
          <Button type="primary" onClick={() => onCompare(selected)}>
            {selected.length ? `对照 ${selected.length} 项` : "清除对照"}
          </Button>
        )
      }
    >
      <div className="run-row">
        <Input
          prefix={<Search size={14} />}
          placeholder="运行编号、实验名或模型"
          aria-label="搜索全部运行"
          maxLength={100}
          style={{ width: "min(310px,100%)" }}
          allowClear
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {primary && (
          <Checkbox checked={compatible} onChange={(e) => setFilter({ page: 1, search, compatible: e.target.checked })}>
            仅限相同评估条件
          </Checkbox>
        )}
        {data && <span className="context">{count(data.total)} 项</span>}
      </div>
      {primary && (
        <div className="run-row comparison-picks">
          <span className="context">
            已选 {selected.length} / {maxPeers}
          </span>
          {peers.map((r) => (
            <Tag
              key={r.id}
              title={r.name}
              closable
              onClose={(e) => {
                e.preventDefault()
                remove(r.id)
              }}
            >
              R{r.number} · {r.config.model}
            </Tag>
          ))}
          {!!selected.length && (
            <button type="button" className="link" onClick={() => setPeers([])}>
              清空选择
            </button>
          )}
        </div>
      )}
      {primary && (
        <p className="fine-print">
          默认对齐电池内容、实际 EOL、任务、预处理版本、观察窗口和评估用途。跨划分对比可只看共同电池。
        </p>
      )}
      {error && <Alert type="error" title={error.message} />}
      <Table<Run>
        rowKey="id"
        size="small"
        scroll={{ x: 1060 }}
        loading={isFetching && !data}
        columns={columns}
        dataSource={data?.runs ?? []}
        rowSelection={
          primary
            ? {
                hideSelectAll: true,
                selectedRowKeys: selected,
                preserveSelectedRowKeys: true,
                onSelect: (r) => toggle(r),
                getCheckboxProps: (r) => ({ disabled: disabled(r), "aria-label": `选择 R${r.number}` }),
              }
            : undefined
        }
        pagination={{
          total: data?.total ?? 0,
          pageSize: 50,
          showSizeChanger: false,
          current: page,
          onChange: (page) => setFilter({ ...filter, page }),
        }}
      />
    </Drawer>
  )
}
