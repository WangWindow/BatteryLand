import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Modal, Radio, Table } from "antd"
import { Merge, Search } from "lucide-react"
import { useState } from "react"
import {
  type CreatedMerge,
  inputName,
  type MergeInput,
  type MergePreview,
  type MergeRequest,
} from "../../../contracts/http/merge"
import { request } from "../../api/http"
import { count } from "../../ui/format"
import { roleLabels } from "./labels"
import { refreshVersions } from "./queries"

interface Props {
  onCreated: (result: CreatedMerge) => void
}

function MergeDialog({ close, onCreated }: Props & { close: () => void }) {
  const { message } = App.useApp()
  const cache = useQueryClient()
  const [name, setName] = useState("")
  const [search, setSearch] = useState("")
  const [selection, setSelection] = useState<MergeRequest>({ ids: [] })
  const { ids, resolution } = selection
  const options = useQuery({
    queryKey: ["datasets", "merge"],
    queryFn: ({ signal }) => request<MergeInput[]>("datasets/merge", { signal }),
  })
  const preview = useQuery({
    queryKey: ["datasets", "merge", selection],
    enabled: ids.length > 0,
    queryFn: ({ signal }) =>
      request<MergePreview>("datasets/merge/preview", { signal, method: "POST", body: JSON.stringify(selection) }),
    retry: false,
  })
  const create = useMutation({
    mutationFn: (signature: string) =>
      request<CreatedMerge>("datasets/merge", {
        method: "POST",
        body: JSON.stringify({ ...selection, name: name.trim(), signature }),
      }),
    onSuccess: async (result) => {
      await refreshVersions(cache, result.version)
      message.success("已创建独立数据集和划分")
      onCreated(result)
      close()
    },
    onError: () => void preview.refetch(),
  })
  const data = preview.data
  const ready =
    data &&
    !preview.error &&
    !preview.isFetching &&
    !data.blockers.length &&
    (!data.conflicts.length || resolution) &&
    name.trim()
  const error = options.error ?? preview.error ?? create.error
  const names = new Map(data?.inputs.map((s) => [s.id, inputName(s)]))
  const rows = options.data?.filter((s) => inputName(s).toLowerCase().includes(search.trim().toLowerCase()))
  return (
    <Modal
      title="合并数据集划分"
      width={820}
      open
      onCancel={close}
      okText="合并并创建"
      cancelText="取消"
      okButtonProps={{ disabled: !ready }}
      confirmLoading={create.isPending}
      onOk={() => ready && create.mutate(data.signature)}
    >
      <p className="context">相同电芯只保留一份。合并后保留原始划分。</p>
      <div className="split-bar">
        <Input
          style={{ width: 260 }}
          aria-label="新数据集划分名称"
          placeholder="新数据集与划分名称"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          style={{ width: 260 }}
          aria-label="搜索可合并的数据集划分"
          placeholder="搜索数据集或划分"
          prefix={<Search size={14} />}
          value={search}
          allowClear
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="context">已选 {ids.length} 项</span>
        {!!ids.length && (
          <Button type="link" size="small" onClick={() => setSelection({ ids: [] })}>
            清空
          </Button>
        )}
      </div>
      <Table<MergeInput>
        rowKey="id"
        size="small"
        scroll={{ x: 545, y: "clamp(106px, 100dvh - 570px, 228px)" }}
        loading={options.isLoading}
        pagination={false}
        dataSource={rows}
        rowSelection={{
          selectedRowKeys: ids,
          preserveSelectedRowKeys: true,
          onChange: (keys) => setSelection({ ids: keys.map(String) }),
          getCheckboxProps: (r) => ({ "aria-label": `合并 ${inputName(r)}` }),
        }}
        columns={[
          { title: "顺序", width: 60, render: (_, s) => ids.indexOf(s.id) + 1 || "" },
          { title: "数据集与划分", render: (_, s) => inputName(s) },
          ...(["train", "validation", "test"] as const).map((role) => ({
            title: roleLabels[role],
            key: role,
            width: 75,
            align: "right" as const,
            dataIndex: ["counts", role],
          })),
        ]}
      />
      <h3>合并预览</h3>
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void options.refetch()
                if (ids.length) void preview.refetch()
              }}
            >
              刷新
            </Button>
          }
        />
      )}
      {preview.isFetching && <p role="status">正在核对内容与身份…</p>}
      {!ids.length && <p className="context">请选择要合并的划分。</p>}
      {data && (
        <>
          <p>
            训练 {count(data.counts.train)} · 验证 {count(data.counts.validation)} · 测试 {count(data.counts.test)} ·
            合并重复记录 {count(data.duplicates)} 项
          </p>
          {data.blockers.length > 0 && (
            <Alert
              type="error"
              title="部分记录无法确定身份或用途"
              description={
                <div className="merge-blockers">
                  {data.blockers.map((text) => (
                    <div key={text}>{text}</div>
                  ))}
                </div>
              }
            />
          )}
          {data.warnings.map((text) => (
            <p className="caution" key={text}>
              {text}
            </p>
          ))}
          {!!data.conflicts.length && (
            <>
              <div className="split-bar">
                <strong>{count(data.conflicts.length)} 块电芯用途冲突</strong>
                <Radio.Group
                  aria-label="用途冲突处理"
                  value={resolution}
                  onChange={(e) => setSelection({ ids, resolution: e.target.value })}
                  options={[
                    { value: "first", label: "沿用先选划分的用途" },
                    { value: "omit", label: "排除冲突电芯" },
                  ]}
                />
              </div>
              <Table
                size="small"
                rowKey="file"
                dataSource={data.conflicts}
                pagination={{ pageSize: 5, hideOnSinglePage: true }}
                columns={[
                  { title: "跨组电池", dataIndex: "file" },
                  {
                    title: "原用途",
                    render: (_, item) =>
                      item.origins.map((o) => `${names.get(o.id)} · ${roleLabels[o.role]}`).join("，"),
                  },
                  {
                    title: "合并后",
                    width: 86,
                    render: (_, item) => (item.result ? roleLabels[item.result] : "待选择"),
                  },
                ]}
              />
            </>
          )}
        </>
      )}
    </Modal>
  )
}

export function MergeSplits({ onCreated }: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon={<Merge size={14} />} onClick={() => setOpen(true)}>
        合并划分
      </Button>
      {open && <MergeDialog close={() => setOpen(false)} onCreated={onCreated} />}
    </>
  )
}
