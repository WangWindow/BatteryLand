import { useQueryClient } from "@tanstack/react-query"
import { App, Button, Dropdown, Empty, Input, Table } from "antd"
import { Copy, Download, Ellipsis, PencilLine, Plus, Search, Trash2 } from "lucide-react"
import { useState } from "react"
import type { DatasetDetail, SplitParameters, SplitVersion } from "../../../contracts/http/datasets"
import { count, dateTime } from "../../ui/format"
import { ImportSplit } from "./ImportSplit"
import { usage, useManage } from "./ManageResource"
import { exportBatteryLife, exportSplit } from "./manifests"
import { splitQuery } from "./queries"
import type { DraftState } from "./SplitEditor"

interface Props {
  data: DatasetDetail
  state: DraftState
  onChange: (next: DraftState) => void
  onExperiment: (id: string) => void
  onPredict: (id: string) => void
}
const modes = { random: "按比例", manual: "手动", inference: "仅推理" }

export function SplitList({ data, state, onChange, onExperiment, onPredict }: Props) {
  const { version, splits } = data
  const cache = useQueryClient()
  const { message, modal } = App.useApp()
  const manage = useManage(version, () => onChange({}))
  const [search, setSearch] = useState("")
  const rows = splits.filter((s) =>
    `S${s.version} ${s.name} ${modes[s.mode]}`.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const begin = (draft?: SplitParameters, updating?: SplitVersion) => {
    const apply = () => onChange({ splitId: "", draft, updating, name: updating?.name })
    if (!state.draft) return apply()
    modal.confirm({
      title: "替换未保存的划分草稿？",
      content: "原有划分不会改变。",
      cancelText: "取消",
      okText: "替换草稿",
      onOk: apply,
    })
  }
  const load = async (s: SplitVersion, action: "edit" | "copy" | "export" | "batteryLife") => {
    try {
      const preview = await cache.fetchQuery({ ...splitQuery(version.id, s.id), staleTime: 0 })
      if (action === "batteryLife") return exportBatteryLife(data, s, preview)
      if (action === "export") return exportSplit(data, s, preview)
      begin(preview.parameters, action === "edit" ? s : undefined)
    } catch (error) {
      message.error((error as Error).message)
    }
  }
  return (
    <>
      <div className="split-bar split-heading">
        <h2>
          数据划分 <span className="context">{count(splits.length)}</span>
        </h2>
        {splits.length > 0 && (
          <Input
            className="resource-search"
            aria-label="搜索划分"
            placeholder="搜索名称或 S 编号"
            value={search}
            prefix={<Search size={14} />}
            onChange={(e) => setSearch(e.target.value)}
            allowClear
          />
        )}
        <span className="spacer" />
        {state.draft && <Button onClick={() => onChange({ ...state, splitId: "" })}>继续编辑草稿</Button>}
        <ImportSplit data={data} disabled={false} onDraft={(parameters) => begin(parameters)} />
        <Button type="primary" icon={<Plus size={15} />} onClick={() => begin()}>
          新建划分
        </Button>
      </div>
      <Table<SplitVersion>
        className="resource-table"
        size="small"
        rowKey="id"
        dataSource={rows}
        scroll={{ x: 740 }}
        pagination={{ hideOnSinglePage: true, defaultPageSize: 15 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={search ? "没有匹配的划分" : "还没有划分。可新建划分或导入已有清单。"}
            />
          ),
        }}
        columns={[
          {
            title: "划分",
            width: "29%",
            render: (_, s) => (
              <>
                <button
                  type="button"
                  className="link resource-name"
                  onClick={() => onChange({ ...state, splitId: s.id })}
                >
                  S{s.version} · {s.name || modes[s.mode]}
                </button>
                <small>{dateTime(s.createdAt)}</small>
              </>
            ),
          },
          ...(["train", "validation", "test"] as const).map((role, i) => ({
            title: ["训练", "验证", "测试"][i],
            width: 62,
            align: "right" as const,
            render: (_: unknown, s: SplitVersion) => count(s.counts[role]),
          })),
          {
            title: "引用",
            render: (_, s) => (
              <span className="context" title={usage(s) || "未使用"}>
                {s.experiments ? `${s.experiments} 个实验` : s.runs ? `${s.runs} 次运行` : s.analyses ? "域诊断" : "无"}
              </span>
            ),
          },
          {
            title: "操作",
            width: 244,
            render: (_, s) => (
              <div className="row-actions">
                <Button type="link" size="small" onClick={() => onChange({ ...state, splitId: s.id })}>
                  查看
                </Button>
                <Button
                  type="link"
                  size="small"
                  onClick={() => void load(s, usage(s) ? "copy" : "edit")}
                  title={usage(s)}
                >
                  {usage(s) ? "复制编辑" : "编辑"}
                </Button>
                <Button
                  type="link"
                  size="small"
                  onClick={() => (s.counts.train ? onExperiment(s.id) : onPredict(s.id))}
                >
                  {s.counts.train ? "新建实验" : s.mode === "inference" ? "推理" : "评估"}
                </Button>
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: [
                      {
                        key: "rename",
                        icon: <PencilLine size={14} />,
                        label: "重命名划分",
                        onClick: () => manage.rename(s),
                      },
                      {
                        key: "copy",
                        icon: <Copy size={14} />,
                        label: "复制为草稿",
                        onClick: () => void load(s, "copy"),
                      },
                      {
                        key: "export",
                        icon: <Download size={14} />,
                        label: "导出完整清单",
                        onClick: () => void load(s, "export"),
                      },
                      {
                        key: "batteryLife",
                        label: "导出 BatteryLife JSON",
                        onClick: () => void load(s, "batteryLife"),
                      },
                    ],
                  }}
                >
                  <Button
                    type="text"
                    size="small"
                    aria-label={`更多划分操作 S${s.version}`}
                    icon={<Ellipsis size={15} />}
                  />
                </Dropdown>
                <Button
                  type="text"
                  size="small"
                  danger
                  title="删除划分"
                  aria-label={`删除划分 S${s.version}`}
                  icon={<Trash2 size={15} />}
                  onClick={() => void manage.remove(s)}
                />
              </div>
            ),
          },
        ]}
      />
    </>
  )
}
