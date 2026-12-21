import { Button, Empty, Input, Select, Table } from "antd"
import { Archive, ArchiveRestore, Copy, Search, Trash2 } from "lucide-react"
import { type ReactNode, useDeferredValue } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import { type Experiment, experimentKinds, experimentTask } from "../../../contracts/http/experiments"
import { count, dateTime } from "../../ui/format"
import { type ExperimentGroup, experimentColor, experimentState, experimentStatus } from "./queries"
import type { useDraft } from "./useDraft"

interface Props {
  group: ExperimentGroup
  simulation?: (item: Experiment) => ReactNode
  draft: ReturnType<typeof useDraft>
  list: Experiment[]
  onBrowse: (version: string, split: string) => void
}

const states = {
  all: "全部状态",
  new: "草稿",
  active: "进行中",
  succeeded: "已完成",
  incomplete: "历史记录不全",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
}

function actionLabel(e: Experiment) {
  if (!e.runId) return e.archived ? "查看" : "编辑"
  if (e.running) return "查看进度"
  return e.state === "succeeded" ? "查看结果" : "查看详情"
}

export function ExperimentList({ group, draft, list, onBrowse, simulation }: Props) {
  const { listView, setListView, open } = draft
  const { filter, search, page } = listView
  const query = useDeferredValue(search).trim().toLowerCase()
  const scope = list.filter((e) => (e.kind === "federated") === !!simulation && e.archived === (group === "archived"))
  const tasks = new Set(scope.map(experimentTask))
  const task = tasks.has(listView.task) ? listView.task : ""
  const rows = scope.filter((e) => {
    if (task && task !== experimentTask(e)) return false
    if (filter !== "all" && filter !== experimentState(e) && !(filter === "active" && e.controlsRunning)) return false
    return [e.name, e.model, simulation ? e.yaml : partitionLabel(e), experimentKinds[e.kind], e.taskType]
      .join(" ")
      .toLowerCase()
      .includes(query)
  })
  return (
    <>
      <div className="experiment-row experiment-filters">
        {tasks.size > 1 && (
          <Select
            className="experiment-task-filter"
            aria-label="任务类型"
            value={task}
            onChange={(task) => setListView({ ...listView, page: 1, task })}
            options={[{ value: "", label: "全部任务类型" }, ...Array.from(tasks, (value) => ({ value, label: value }))]}
          />
        )}
        <Input
          className="resource-search"
          aria-label="搜索实验"
          placeholder={simulation ? "搜索方案、策略或客户端" : "搜索实验、任务、模型或数据集"}
          prefix={<Search size={14} />}
          value={search}
          onChange={(e) => setListView({ ...listView, page: 1, search: e.target.value })}
          allowClear
        />
        <Select
          aria-label="实验状态"
          value={filter}
          onChange={(filter) => setListView({ ...listView, page: 1, filter })}
          options={Object.entries(states)
            .filter(
              ([value]) =>
                value !== "incomplete" || filter === value || scope.some((e) => experimentState(e) === value),
            )
            .map(([value, label]) => ({ value, label }))}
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
        onRow={(e) => ({
          onClick: (event) => {
            if (!(event.target as HTMLElement).closest("button,a") && !window.getSelection()?.toString()) open(e)
          },
          style: { cursor: "pointer" },
        })}
        pagination={{
          hideOnSinglePage: true,
          pageSize: 15,
          showSizeChanger: false,
          current: Math.max(1, Math.min(page, Math.ceil(rows.length / 15))),
          onChange: (page) => setListView({ ...listView, page }),
        }}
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
                  {experimentTask(e)} · {e.model}
                </small>
              </>
            ),
          },
          {
            title: simulation ? "策略与客户端" : "数据集与划分",
            render: (_, e) =>
              simulation ? (
                simulation(e)
              ) : e.removedSplits.includes(e.splitId) ? (
                <span className="context">{partitionLabel(e)} · 快照</span>
              ) : (
                <button type="button" className="link resource-name" onClick={() => onBrowse(e.versionId, e.splitId)}>
                  {partitionLabel(e)}
                </button>
              ),
          },
          {
            title: "状态",
            width: 138,
            render: (_, e) => (
              <>
                <span className={experimentColor(e)}>{experimentStatus(e)}</span>
                {e.planned > 1 ? (
                  <small>
                    微调完成 {e.completed} / {e.planned} 项
                  </small>
                ) : e.epoch && e.epochs ? (
                  <small>
                    {e.kind === "federated" ? "Round" : "Epoch"} {e.epoch}
                    {e.running && ` / ${e.epochs}`}
                  </small>
                ) : null}
                {e.controlsRunning > 0 ? (
                  <small>{e.controlsRunning} 项对照进行中</small>
                ) : (
                  e.controls > 0 && <small>另有 {e.controls} 项对照</small>
                )}
              </>
            ),
          },
          {
            title: "创建时间",
            width: 150,
            sorter: (a, b) => a.createdAt - b.createdAt,
            render: (_, e) => (
              <span className="context" title={`更新于 ${dateTime(e.updatedAt)}`}>
                {dateTime(e.createdAt)}
              </span>
            ),
          },
          {
            title: "操作",
            width: 182,
            render: (_, e) => (
              <div className="row-actions">
                <Button size="small" type="link" onClick={() => open(e)}>
                  {actionLabel(e)}
                </Button>
                <Button
                  size="small"
                  type="link"
                  aria-label={`用此配置新建 · ${e.name}`}
                  title="用此配置新建"
                  icon={<Copy size={14} />}
                  onClick={() => draft.duplicate(e)}
                />
                <Button
                  size="small"
                  type="text"
                  title={e.archived ? "还原实验" : e.running || e.controlsRunning ? "任务结束后可归档" : "归档实验"}
                  aria-label={`${e.archived ? "还原" : "归档"}实验 ${e.name}`}
                  icon={e.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                  disabled={!!(e.running || e.controlsRunning)}
                  onClick={() => draft.toggleArchive.mutate(e)}
                />
                <Button
                  size="small"
                  type="text"
                  danger
                  title={e.running || e.controlsRunning ? "任务结束后可删除" : "删除实验"}
                  disabled={!!(e.running || e.controlsRunning)}
                  aria-label={`删除实验 ${e.name}`}
                  icon={<Trash2 size={15} />}
                  onClick={() => void draft.removeDraft(e)}
                />
              </div>
            ),
          },
        ]}
      />
    </>
  )
}
