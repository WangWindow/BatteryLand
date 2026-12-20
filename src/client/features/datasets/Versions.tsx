import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Drawer, Dropdown, Input, Select, Spin, Table } from "antd"
import { FolderSearch, History, ListRestart } from "lucide-react"
import { useState } from "react"
import type { FileQuery } from "../../../contracts/http/data"
import type { DatasetDetail, DatasetMember, DatasetVersion } from "../../../contracts/http/datasets"
import { inputName } from "../../../contracts/http/merge"
import { request } from "../../api/http"
import { count, dateTime, size } from "../../ui/format"
import { refreshSelection, selectionQuery } from "../data/queries"
import { relativePath } from "./labels"
import { datasetQuery, refreshVersions } from "./queries"

export type BrowseDirectory = (id: string, options: Partial<FileQuery>) => void

interface Difference {
  file: string
  description: string
}

function differences(before: DatasetMember[], after: DatasetMember[]) {
  const original = new Map(before.map((file) => [relativePath(file), file]))
  const rows: Difference[] = []
  for (const file of after) {
    const path = relativePath(file)
    const old = original.get(path)
    const reasons: string[] = []
    if (!old) reasons.push("新增")
    else {
      original.delete(path)
      if (file.digest !== old.digest) reasons.push("内容变化")
      if (file.cycles !== old.cycles || file.rawLabel !== old.rawLabel)
        reasons.push(`EOL ${old.rawLabel ?? "—"} → ${file.rawLabel ?? "—"}`)
      if (file.labelFile !== old.labelFile || file.labelKey !== old.labelKey) reasons.push("标签来源变化")
    }
    if (reasons.length) rows.push({ file: path, description: reasons.join("，") })
  }
  for (const file of original.keys()) rows.push({ file, description: "移除" })
  return rows
}

function CompareVersions({ versions, data }: { versions: DatasetVersion[]; data: DatasetDetail }) {
  const { version, members } = data
  const candidates = versions.filter((v) => v.id !== version.id)
  const [baseline, setBaseline] = useState(
    () => candidates.find((v) => v.version === version.version - 1)?.id ?? candidates[0]?.id ?? "",
  )
  const other = useQuery(datasetQuery(baseline))
  if (!candidates.length) return null
  const changes = other.data ? differences(other.data.members, members) : []
  return (
    <>
      <div className="file-heading">
        <h2>成员变化</h2>
        <Select
          aria-label="比较版本"
          value={baseline}
          onChange={setBaseline}
          options={candidates.map((v) => ({ value: v.id, label: `数据版本 ${v.version}` }))}
        />
        <span>→ 数据版本 {version.version}</span>
      </div>
      {other.error && <Alert type="error" title={other.error.message} />}
      {other.data && other.data.version.sourceId !== version.sourceId && (
        <p className="caution">两个版本来自不同数据源，按相对路径比较。</p>
      )}
      <p className="fine-print">
        {other.data &&
          `新增、移除或变化 ${count(changes.length)} 项。${changes.length ? "" : "两个版本的成员内容和标签一致。"}`}
      </p>
      {other.isLoading && <Spin />}
      {!!changes.length && (
        <Table<Difference>
          rowKey="file"
          size="small"
          dataSource={changes}
          pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
          columns={[
            { title: "文件", dataIndex: "file" },
            { title: "相对基准版本", dataIndex: "description", width: 155 },
          ]}
        />
      )}
    </>
  )
}

export function Restore({ data, onBrowse }: { data: DatasetDetail; onBrowse: BrowseDirectory }) {
  const { version, members } = data
  const cache = useQueryClient()
  const { message, modal } = App.useApp()
  const [loading, setLoading] = useState(false)
  const origins = new Map(members.map((m) => [m.sourceId, m.sourceName]))
  const restore = useMutation({
    mutationFn: ({ key, sourceId }: { key: string; sourceId: string }) =>
      request<{ sourceId: string }>(`datasets/${version.id}/selection`, {
        method: "POST",
        body: JSON.stringify({ key, sourceId }),
      }),
    onSuccess: async ({ sourceId }) => {
      await Promise.all([refreshSelection(cache, sourceId), cache.invalidateQueries({ queryKey: ["logs"] })])
      message.success("已按数据版本恢复选择")
      onBrowse(sourceId, { filter: "selected" })
    },
    onError: (error: Error) => void message.error(error.message),
  })
  const confirm = async (sourceId: string) => {
    setLoading(true)
    try {
      const info = await cache.fetchQuery(selectionQuery(sourceId))
      const chosen = members.filter((m) => m.sourceId === sourceId)
      modal.confirm({
        title: "在购物车编辑这份数据集的成员？",
        content: `将用数据版本 ${version.version} 中来自 ${origins.get(sourceId)} 的 ${count(chosen.length)} 个文件替换该来源原有的 ${count(info.count)} 项选择。其他来源、原始文件和历史版本保持不变。`,
        okText: "在购物车编辑",
        cancelText: "取消",
        onOk: () => restore.mutateAsync({ key: info.key, sourceId }).catch(() => {}),
      })
    } catch (error) {
      message.error(error instanceof Error ? error.message : "读取当前选择失败。")
    } finally {
      setLoading(false)
    }
  }
  if (origins.size > 1)
    return (
      <Dropdown
        trigger={["click"]}
        menu={{
          items: Array.from(origins, ([key, label]) => ({
            key,
            label,
            disabled: members.some((m) => m.sourceId === key && m.state !== "current"),
          })),
          onClick: ({ key }) => void confirm(key),
        }}
      >
        <Button loading={loading || restore.isPending} icon={<ListRestart size={15} />}>
          按来源恢复选择
        </Button>
      </Dropdown>
    )
  return (
    <Button
      onClick={() => void confirm(version.sourceId)}
      loading={loading || restore.isPending}
      icon={<ListRestart size={15} />}
      disabled={!data.sourcePresent || members.some((m) => m.state !== "current")}
    >
      编辑成员
    </Button>
  )
}

function DatasetNote({ version }: { version: DatasetVersion }) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const [value, setValue] = useState<string>()
  const save = useMutation({
    mutationFn: (note: string) =>
      request<void>(`datasets/${version.id}/note`, {
        method: "PUT",
        body: JSON.stringify({ note, previous: version.note }),
      }),
    onSuccess: async () => {
      await refreshVersions(cache, version.id)
      setValue(undefined)
      message.success("已更新数据集备注")
    },
  })
  if (value === undefined)
    return (
      <>
        <span style={{ whiteSpace: "pre-wrap" }}>{version.note || "暂无备注"}</span>
        <Button type="link" size="small" onClick={() => setValue(version.note)}>
          编辑备注
        </Button>
      </>
    )
  return (
    <>
      <Input.TextArea
        aria-label="编辑数据集备注"
        maxLength={2000}
        autoSize={{ minRows: 2, maxRows: 8 }}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button type="primary" size="small" loading={save.isPending} onClick={() => save.mutate(value)}>
        保存备注
      </Button>
      <Button type="text" size="small" onClick={() => setValue(undefined)}>
        取消
      </Button>
      {save.error && <Alert type="error" title={save.error.message} />}
    </>
  )
}

export function VersionInfo({
  data,
  versions,
  onBrowse,
}: {
  data: DatasetDetail
  versions: DatasetVersion[]
  onBrowse: BrowseDirectory
}) {
  const [open, setOpen] = useState(false)
  const { version, members } = data
  const missing = members.filter((member) => member.state !== "current").length
  return (
    <>
      <Button icon={<History size={15} />} onClick={() => setOpen(true)}>
        版本详情
      </Button>
      {open && (
        <Drawer
          open
          title={`${version.name} · 数据版本 ${version.version}`}
          onClose={() => setOpen(false)}
          size="min(520px,96vw)"
        >
          {data.mergedFrom && (
            <>
              <h2>合并来源</h2>
              {data.mergedFrom.map((v) => (
                <p key={v.id}>
                  {inputName(v)} · {v.signature.slice(0, 12)}
                </p>
              ))}
            </>
          )}
          <div className="file-heading">
            {data.mergedFrom ? (
              Array.from(new Map(data.members.map((m) => [m.sourceId, m.sourceName])), ([id, name]) => (
                <Button
                  key={id}
                  icon={<FolderSearch size={15} />}
                  onClick={() => {
                    setOpen(false)
                    onBrowse(id, {})
                  }}
                >
                  打开 {name}
                </Button>
              ))
            ) : (
              <Button
                icon={<FolderSearch size={15} />}
                disabled={!data.sourcePresent}
                onClick={() => {
                  setOpen(false)
                  onBrowse(version.sourceId, data.selectionView)
                }}
              >
                打开保存时的目录
              </Button>
            )}
          </div>
          <p className="fine-print">目录展示当前文件，版本成员可能来自多个文件夹。打开目录不会改动购物车。</p>
          {!!missing && <Alert type="warning" title={`${count(missing)} 项与当前索引不一致，无法完整恢复选择。`} />}
          <dl className="metadata">
            <dt>数据集备注</dt>
            <dd>
              <DatasetNote version={version} />
            </dd>
            <dt>创建时间</dt>
            <dd>{dateTime(version.createdAt)}</dd>
            <dt>来源目录</dt>
            <dd>
              {version.sourceName} · {version.sourceId.slice(0, 8)}
            </dd>
            <dt>来源索引</dt>
            <dd>{dateTime(version.scannedAt)}</dd>
            <dt>文件总量</dt>
            <dd>
              {count(version.files)} 个 · {size(members.reduce((s, f) => s + f.bytes, 0))}
            </dd>
            <dt>不同内容</dt>
            <dd>{count(version.contents)} 份</dd>
            <dt>有效标签</dt>
            <dd>{count(version.labelled)} 个</dd>
            <dt>版本标识</dt>
            <dd>
              <code>{version.id}</code>
            </dd>
            <dt>成员摘要</dt>
            <dd>
              <code>{version.signature}</code>
            </dd>
          </dl>
          <CompareVersions data={data} versions={versions} />
        </Drawer>
      )}
    </>
  )
}
