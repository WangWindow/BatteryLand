import { Button, Dropdown, Empty, Input, Select, Table } from "antd"
import { Archive, ArchiveRestore, Copy, Ellipsis, Search, Trash2 } from "lucide-react"
import { type ReactNode, useDeferredValue, useState } from "react"
import { partitionLabel, splitLabel } from "../../../contracts/http/datasets"
import { type Experiment, experimentKinds } from "../../../contracts/http/experiments"
import { count, dateTime } from "../../ui/format"
import { useResourceSidebar } from "../../workbench/navigation"
import { stateNames } from "../runs/queries"
import { RunHistory } from "../runs/RunHistory"
import { type ExperimentGroup, experimentGroups, inGroup } from "./queries"
import type { useDraft } from "./useDraft"

interface Props {
  group: ExperimentGroup
  simulation?: (item: Experiment) => ReactNode
  draft: ReturnType<typeof useDraft>
  list: Experiment[]
  onBrowse: (version: string, split: string) => void
  onRun: (id: string) => void
}

const states = {
  all: "全部状态",
  new: "未运行",
  active: "进行中",
  succeeded: "已完成",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
}

export function ExperimentList({ group, draft, list, onBrowse, onRun, simulation }: Props) {
  const sidebar = useResourceSidebar()
  const [filter, setFilter] = useState("all")
  const [search, setSearch] = useState("")
  const [history, setHistory] = useState<Experiment>()
  const query = useDeferredValue(search).trim().toLowerCase()
  const scope = list.filter((e) =>
    simulation ? e.kind === "federated" && e.archived === (group === "archived") : inGroup(e, group),
  )
  const rows = scope.filter((e) => {
    const state = e.running ? "active" : (e.state ?? "new")
    if (filter !== "all" && filter !== state) return false
    return [
      e.name,
      e.id,
      e.model,
      simulation ? e.yaml : partitionLabel(e),
      `D${e.version}`,
      `S${e.split}`,
      experimentKinds[e.kind],
    ]
      .join(" ")
      .toLowerCase()
      .includes(query)
  })
  const open = (e: Experiment) => draft.switchTo({ name: e.name, yaml: e.yaml, saved: e })
  return (
    <>
      <div className="experiment-row experiment-filters">
        {!sidebar && !simulation && (
          <Select
            aria-label="实验分类"
            value={group}
            onChange={(value) => draft.switchTo(undefined, value)}
            options={Object.entries(experimentGroups).map(([value, label]) => ({ value, label }))}
          />
        )}
        <Input
          className="resource-search"
          aria-label="搜索实验"
          placeholder={simulation ? "搜索方案、策略或客户端" : "搜索实验、模型或数据集"}
          prefix={<Search size={14} />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          allowClear
        />
        <Select
          aria-label="实验状态"
          value={filter}
          onChange={setFilter}
          options={Object.entries(states).map(([value, label]) => ({ value, label }))}
        />
        <span className="spacer" />
        <span className="context">
          {rows.length !== scope.length ? `匹配 ${count(rows.length)} / ` : "共 "}
          {count(scope.length)} 项
        </span>
      </div>
      <Table<Experiment>
        className="resource-table"
        rowKey="id"
        size="small"
        dataSource={rows}
        pagination={{ hideOnSinglePage: true, defaultPageSize: 15 }}
        scroll={{ x: 780 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                scope.length
                  ? "没有匹配的实验"
                  : group === "archived"
                    ? "还没有归档实验"
                    : simulation
                      ? "新建模拟后，为每个客户端选择一份含训练电芯的数据划分。"
                      : "暂无实验，可从已有划分新建或直接导入 YAML"
              }
            />
          ),
        }}
        columns={[
          {
            title: simulation ? "模拟方案" : "实验名称",
            width: "29%",
            render: (_, e) => (
              <>
                <button type="button" className="link resource-name" onClick={() => open(e)}>
                  {e.name}
                </button>
                <small>
                  {experimentKinds[e.kind]} · {e.model} · 修订 {e.revision}
                </small>
              </>
            ),
          },
          {
            title: simulation ? "策略与客户端" : "数据集与划分",
            render: (_, e) =>
              simulation ? (
                simulation(e)
              ) : (
                <>
                  <button type="button" className="link resource-name" onClick={() => onBrowse(e.versionId, e.splitId)}>
                    {e.dataset}
                  </button>
                  <small>
                    数据版本 {e.version} · {splitLabel(e.split, e.splitName === e.dataset ? undefined : e.splitName)}
                  </small>
                </>
              ),
          },
          {
            title: "最近运行",
            width: 127,
            render: (_, e) =>
              e.runId && e.state ? (
                <>
                  <button type="button" className="link" onClick={() => e.runId && onRun(e.runId)}>
                    R{e.runNumber} · {stateNames[e.state]}
                  </button>
                  <small>
                    <button type="button" className="link" onClick={() => setHistory(e)}>
                      {e.running ? `${e.running} 项进行中 · ` : ""}共 {e.runs} 次
                    </button>
                  </small>
                </>
              ) : (
                <span className="context">未运行</span>
              ),
          },
          {
            title: "更新时间",
            width: 150,
            sorter: (a, b) => a.updatedAt - b.updatedAt,
            render: (_, e) => <span className="context">{dateTime(e.updatedAt)}</span>,
          },
          {
            title: "操作",
            width: 147,
            render: (_, e) => (
              <div className="row-actions">
                <Button size="small" type="link" onClick={() => open(e)}>
                  {e.archived ? "查看" : "编辑"}
                </Button>
                <Button
                  size="small"
                  type="link"
                  aria-label={`复制实验 ${e.name}`}
                  title="以此为模板新建"
                  icon={<Copy size={14} />}
                  onClick={() => draft.duplicate(e)}
                />
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: [
                      { key: "runs", label: "全部运行记录", disabled: !e.runs, onClick: () => setHistory(e) },
                      {
                        key: "archive",
                        icon: e.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />,
                        label: e.archived ? "还原实验" : "归档实验",
                        disabled: !!e.running,
                        onClick: () => draft.toggleArchive.mutate(e),
                      },
                    ],
                  }}
                >
                  <Button
                    size="small"
                    type="text"
                    aria-label={`更多实验操作 ${e.name}`}
                    icon={<Ellipsis size={15} />}
                  />
                </Dropdown>
                <Button
                  size="small"
                  type="text"
                  danger
                  title="删除实验"
                  aria-label={`删除实验 ${e.name}`}
                  icon={<Trash2 size={15} />}
                  onClick={() => void draft.removeDraft(e)}
                />
              </div>
            ),
          },
        ]}
      />
      {history && (
        <RunHistory
          experiment={history}
          initial={[]}
          onClose={() => setHistory(undefined)}
          onOpen={(id) => {
            setHistory(undefined)
            onRun(id)
          }}
          onCompare={() => {}}
        />
      )}
    </>
  )
}
