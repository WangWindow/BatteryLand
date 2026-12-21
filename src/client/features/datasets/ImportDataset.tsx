import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Modal, Spin } from "antd"
import { FileJson, RefreshCw } from "lucide-react"
import { useId, useMemo, useRef, useState } from "react"
import type { CreatedMerge } from "../../../contracts/http/merge"
import type { ImportPreview, ImportRequest } from "../../../contracts/http/splitImport"
import { request } from "../../api/http"
import { count } from "../../ui/format"
import { ImportMatches } from "./ImportMatches"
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
        entries: manifest.entries.map(({ file, role }, index) => ({ file, role, selected: selection[index] })),
        inference: false,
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
      <p>选择 DeepPlatform 的 data_split 文件。按文件名匹配已登记的数据源，遇到不同内容或标签时可选择来源。</p>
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
            {load.data.file} · {manifest?.name}
          </span>
        )}
        {payload && (
          <Button icon={<RefreshCw size={14} />} loading={preview.isFetching} onClick={() => void preview.refetch()}>
            重新核对
          </Button>
        )}
      </div>
      {manifest && (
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
              <ImportMatches
                issues={data.issues}
                entries={payload?.entries ?? []}
                selection={selection}
                onSelect={(index, id) => setSelection((prev) => ({ ...prev, [index]: id }))}
                onBrowse={(source, options) => {
                  onBrowse(source, options)
                  close()
                }}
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
