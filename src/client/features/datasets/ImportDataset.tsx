import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Modal, Select, Spin, Table } from "antd"
import { FileJson, RefreshCw } from "lucide-react"
import { useId, useMemo, useRef, useState } from "react"
import type { CreatedMerge } from "../../../contracts/http/merge"
import type { ImportIssue, ImportPreview, ImportRequest } from "../../../contracts/http/splitImport"
import { request } from "../../api/http"
import { count } from "../../ui/format"
import { roleLabels } from "./labels"
import { type Manifest, readManifest } from "./manifests"
import { refreshVersions } from "./queries"
import type { BrowseDirectory } from "./Versions"

interface Props {
  onCreated: (result: CreatedMerge) => void
  onBrowse: BrowseDirectory
}
interface Load {
  file: string
  manifest: Manifest
}

function Dialog({ onBrowse, onCreated, close }: Props & { close: () => void }) {
  const id = useId()
  const { message } = App.useApp()
  const cache = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [selection, setSelection] = useState<Record<number, string>>({})
  const load = useMutation({
    mutationFn: async (file: File): Promise<Load> => ({ file: file.name, manifest: await readManifest(file) }),
    onSuccess: ({ manifest }) => {
      setName(manifest.name.slice(0, 80))
      setSelection({})
    },
  })
  const manifest = load.data?.manifest
  const payload = useMemo<ImportRequest | undefined>(
    () =>
      manifest && {
        entries: manifest.entries.map(({ file, snapshot, role }, index) => ({
          file,
          snapshot,
          role,
          selected: selection[index],
        })),
        inference: manifest.rule?.mode === "inference",
      },
    [manifest, selection],
  )
  const preview = useQuery({
    queryKey: ["import-dataset", load.submittedAt, selection],
    gcTime: 0,
    enabled: !!payload,
    retry: false,
    queryFn: ({ signal }) =>
      request<ImportPreview>("datasets/import/preview", { method: "POST", body: JSON.stringify(payload), signal }),
  })
  const create = useMutation({
    mutationFn: (signature: string) =>
      request<CreatedMerge>("datasets/import", {
        method: "POST",
        body: JSON.stringify({ ...payload, name: name.trim(), signature }),
      }),
    onSuccess: async (result) => {
      await refreshVersions(cache, result.version)
      onCreated(result)
      message.success("已从清单创建数据集和划分")
      close()
    },
    onError: () => void preview.refetch(),
  })
  const data = preview.data
  const error = load.error ?? preview.error ?? create.error
  const pending = load.isPending || create.isPending
  const blocked =
    !data ||
    !name.trim() ||
    pending ||
    preview.isFetching ||
    !!preview.error ||
    !!data.issues.length ||
    !!data.blockers.length
  return (
    <Modal
      open
      title="从 JSON 新建数据集与划分"
      width={780}
      okText="导入并创建"
      cancelText="取消"
      onCancel={close}
      confirmLoading={create.isPending}
      okButtonProps={{ disabled: blocked }}
      onOk={() => !blocked && create.mutate(data.signature)}
    >
      <p>
        在已登记的数据源匹配文件。支持 BatteryLife 的 dataset 与 train、val、test 中任意组，或 BatteryLand 完整清单。
      </p>
      <div className="split-bar">
        <input
          hidden
          type="file"
          ref={input}
          accept=".json,application/json"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ""
            if (file) {
              create.reset()
              load.mutate(file)
            }
          }}
        />
        <Button
          loading={load.isPending}
          disabled={pending}
          onClick={() => input.current?.click()}
          icon={<FileJson size={14} />}
        >
          选择 JSON 清单
        </Button>
        {load.data && (
          <span className="context truncate">
            {load.data.file} · {manifest?.kind}
          </span>
        )}
        {payload && (
          <Button icon={<RefreshCw size={14} />} loading={preview.isFetching} onClick={() => void preview.refetch()}>
            重新核对
          </Button>
        )}
      </div>
      {manifest && (
        <>
          <p>
            <label htmlFor={`${id}-name`}>
              数据集与划分名称
              <Input
                id={`${id}-name`}
                aria-label="导入的数据集与划分名称"
                maxLength={80}
                placeholder="数据集与划分名称"
                value={name}
                onChange={(e) => {
                  create.reset()
                  setName(e.target.value)
                }}
                disabled={create.isPending}
              />
            </label>
          </p>
          <p className="context">
            {manifest.kind === "BatteryLife"
              ? "该格式只记录文件名，请核对来源。"
              : "将按导出时的分组固定成员，并核对文件摘要、编号和标签。如需恢复划分规则，请在原数据集中导入草稿。"}
          </p>
        </>
      )}
      {preview.isLoading && <Spin size="small" />}
      {error && <Alert type="error" title={error.message} />}
      {data && (
        <>
          <p>
            训练 {count(data.counts.train)} · 验证 {count(data.counts.validation)} · 测试 {count(data.counts.test)} ·
            排除 {count(data.counts.excluded)}
          </p>
          {!!data.blockers.length && <Alert type="error" title={data.blockers.join(" ")} />}
          {data.warnings.map((text) => (
            <p className="caution" key={text}>
              {text}
            </p>
          ))}
          {!!Object.keys(selection).length && (
            <Button type="link" size="small" onClick={() => setSelection({})}>
              重选同名文件来源
            </Button>
          )}
          {data.issues.length > 0 ? (
            <>
              <p className="caution">请处理 {count(data.issues.length)} 项匹配问题</p>
              <Table<ImportIssue>
                size="small"
                rowKey="index"
                dataSource={data.issues}
                pagination={{ pageSize: 5, hideOnSinglePage: true }}
                columns={[
                  {
                    title: "清单文件",
                    width: "36%",
                    render: (_, r) => {
                      const entry = payload?.entries[r.index]
                      return (
                        <>
                          {r.file}
                          {entry && <div className="context">{roleLabels[entry.role]}</div>}
                        </>
                      )
                    },
                  },
                  {
                    title: "匹配情况",
                    render: (_, r) => (
                      <>
                        <div>{r.reason}</div>
                        {r.options.length > 1 && (
                          <Select
                            aria-label={`${r.file} 的来源`}
                            style={{ width: "100%" }}
                            placeholder="选择来源"
                            value={selection[r.index]}
                            options={r.options.map((o) => ({
                              value: o.id,
                              label: [o.source, o.path, o.issue].filter(Boolean).join(" · "),
                              disabled: !!o.issue,
                            }))}
                            onChange={(id) => setSelection((prev) => ({ ...prev, [r.index]: id }))}
                          />
                        )}
                        {r.options
                          .filter((o) => o.issue || r.options.length === 1)
                          .map((option) => (
                            <div key={option.id}>
                              <button
                                type="button"
                                className="link"
                                onClick={() => {
                                  const entry = payload?.entries[r.index]
                                  if (!entry) return
                                  onBrowse(option.sourceId, {
                                    group: option.path.slice(0, -entry.file.length - 1),
                                    search: entry.file,
                                  })
                                  close()
                                }}
                              >
                                {option.source} · {option.path}
                              </button>
                            </div>
                          ))}
                      </>
                    ),
                  },
                ]}
              />
            </>
          ) : (
            !data.blockers.length && <Alert type="success" showIcon title="已匹配全部文件，确认名称后即可创建。" />
          )}
        </>
      )}
    </Modal>
  )
}

export function ImportDataset(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon={<FileJson size={14} />} onClick={() => setOpen(true)}>
        从 JSON 新建
      </Button>
      {open && <Dialog {...props} close={() => setOpen(false)} />}
    </>
  )
}
