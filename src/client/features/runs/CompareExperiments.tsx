import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Drawer, Input, Table, type TableProps, Tag } from "antd"
import { Search } from "lucide-react"
import { useEffect, useState } from "react"
import { aggregation } from "../../../contracts/compute/federation"
import { partitionLabel } from "../../../contracts/http/datasets"
import { evaluationLabel, evaluationRole, modelLabel, samePredictionRange } from "../../../contracts/http/experiments"
import type { Run } from "../../../contracts/http/runs"
import { count, dateTime, predictionLabel } from "../../ui/format"
import { runScore } from "../../ui/metrics"
import { queueQuery, runTitle } from "./queries"

interface Props {
  primary: Run
  initial: Run[]
  onClose: () => void
  onCompare: (ids: string[]) => void
}

export const maxPeers = 5
export function CompareExperiments({ primary, initial, onClose, onCompare }: Props) {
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
    queueQuery(page, "", {
      compareTo: primary.id,
      compatibleWith: compatible ? primary.id : undefined,
      search,
    }),
  )
  const selected = peers.map((r) => r.id)
  const remove = (id: string) => setPeers((items) => items.filter((r) => r.id !== id))
  const disabled = (run: Run) => !selected.includes(run.id) && peers.length >= maxPeers
  const toggle = (run: Run) => {
    if (selected.includes(run.id)) return remove(run.id)
    if (!disabled(run)) setPeers((items) => [...items, run])
  }
  const columns: TableProps<Run>["columns"] = [
    {
      title: "实验",
      width: 245,
      render: (_, r) => (
        <button
          type="button"
          className="link resource-name"
          title={r.name}
          disabled={disabled(r)}
          onClick={() => toggle(r)}
        >
          {r.experimentName}
          {r.trial && <small>{runTitle(r)}</small>}
        </button>
      ),
    },
    { title: "模型", width: 154, render: (_, r) => modelLabel(r.config) },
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
    {
      title: "条件",
      width: 90,
      render: (_, r) =>
        r.testKey === primary.testKey && samePredictionRange(r.config, primary.config) ? (
          <span className="positive">一致</span>
        ) : (
          <span className="caution" title={predictionLabel(r.config)}>
            不同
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
      title={`选择对照实验 · ${primary.experimentName}${primary.trial ? `（${runTitle(primary)}）` : ""}`}
      size="min(1150px,98vw)"
      extra={
        <Button type="primary" disabled={!selected.length && !initial.length} onClick={() => onCompare(selected)}>
          {selected.length ? `对照 ${selected.length} 项` : initial.length ? "清除对照" : "开始对比"}
        </Button>
      }
    >
      <div className="run-row">
        <Input
          prefix={<Search size={14} />}
          placeholder="搜索实验名或模型"
          aria-label="搜索对照实验"
          maxLength={100}
          style={{ width: "min(310px,100%)" }}
          allowClear
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <Checkbox checked={compatible} onChange={(e) => setFilter({ page: 1, search, compatible: e.target.checked })}>
          仅限相同评估条件
        </Checkbox>
        {data && <span className="context">{count(data.total)} 项</span>}
      </div>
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
            {r.name} · {dateTime(r.createdAt)}
          </Tag>
        ))}
        {!!selected.length && (
          <button type="button" className="link" onClick={() => setPeers([])}>
            清空选择
          </button>
        )}
      </div>
      <p className="fine-print">{predictionLabel(primary.config)}。跨划分对比时，可选择只看共同电池。</p>
      {error && <Alert type="error" title={error.message} />}
      <Table<Run>
        className="resource-table"
        locale={{
          emptyText: compatible
            ? "没有其他评估条件一致的实验，可取消勾选后比较共同电池。"
            : "没有找到其他可对比的实验。",
        }}
        onRow={(row) => ({
          style: { cursor: disabled(row) ? "default" : "pointer" },
          onClick: (e) => {
            if (!(e.target as HTMLElement).closest("button,input,label,.ant-table-selection-column")) toggle(row)
          },
        })}
        rowKey="id"
        size="small"
        scroll={{ x: 1060 }}
        loading={isFetching && !data}
        columns={columns}
        dataSource={data?.runs ?? []}
        rowSelection={{
          hideSelectAll: true,
          selectedRowKeys: selected,
          preserveSelectedRowKeys: true,
          onSelect: (r) => toggle(r),
          getCheckboxProps: (r) => ({
            disabled: disabled(r),
            "aria-label": `选择 ${r.name} · ${dateTime(r.createdAt)}`,
          }),
        }}
        pagination={{
          hideOnSinglePage: true,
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
