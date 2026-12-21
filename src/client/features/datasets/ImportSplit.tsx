import { useQueryClient } from "@tanstack/react-query"
import { App, Button, Modal } from "antd"
import { FileUp } from "lucide-react"
import { useRef, useState } from "react"
import type { DatasetDetail, SplitParameters } from "../../../contracts/http/datasets"
import type { ImportIssue } from "../../../contracts/http/splitImport"
import { count } from "../../ui/format"
import { ImportMatches } from "./ImportMatches"
import { importSplit, type Manifest, readManifest } from "./manifests"
import { previewQuery } from "./queries"

export function ImportSplit({
  data,
  onDraft,
  disabled,
}: {
  data: DatasetDetail
  onDraft: (parameters: SplitParameters) => void
  disabled: boolean
}) {
  const [loading, setLoading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const cache = useQueryClient()
  const { modal } = App.useApp()
  const [source, setSource] = useState<{ manifest: Manifest; conflicts: ImportIssue[] }>()
  const [selection, setSelection] = useState<Record<number, string>>({})
  const read = async (file: File | Manifest) => {
    setLoading(true)
    try {
      const manifest = file instanceof File ? await readManifest(file) : file
      const result = importSplit(manifest, data, file instanceof File ? {} : selection)
      if ("conflicts" in result) {
        if (file instanceof File) setSelection({})
        setSource({ manifest, conflicts: result.conflicts })
        return
      }
      setSource(undefined)
      const preview = await cache.fetchQuery(previewQuery(data.version.id, result.parameters))
      if (preview.blockers.length) throw new Error(preview.blockers.join(" "))
      // 清单列出的成员固定用途，未列出的成员排除
      if (preview.assignments.some((row) => result.roles.get(row.id) !== row.role))
        throw new Error("划分中的用途与当前成员不一致。")
      const totals = preview.counts
      modal.confirm({
        title: "将划分载入草稿？",
        content: (
          <>
            <p>
              {result.name} → {data.version.name} · 数据版本 {data.version.version}
            </p>
            <p>
              训练 {count(totals.train)} · 验证 {count(totals.validation)} · 测试 {count(totals.test)} · 排除{" "}
              {count(totals.excluded)}
            </p>
            {result.notes.map((note) => (
              <p className="caution" key={note}>
                {note}
              </p>
            ))}
            <p className="fine-print">将替换当前未保存的草稿。未列出的成员会被排除。</p>
          </>
        ),
        okText: "载入草稿",
        cancelText: "取消",
        onOk: () => onDraft(preview.parameters),
      })
    } catch (error) {
      modal.error({ title: "无法导入划分", content: error instanceof Error ? error.message : "清单读取错误。" })
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      {source && (
        <Modal
          open
          title="确认同名文件来源"
          width={780}
          onCancel={() => setSource(undefined)}
          okText="核对划分"
          okButtonProps={{ disabled: source.conflicts.some((issue) => !selection[issue.index]) }}
          confirmLoading={loading}
          onOk={() => void read(source.manifest)}
        >
          <ImportMatches
            issues={source.conflicts}
            entries={source.manifest.entries}
            selection={selection}
            onSelect={(index, id) => setSelection((prev) => ({ ...prev, [index]: id }))}
          />
        </Modal>
      )}
      <input
        type="file"
        accept=".json,application/json"
        hidden
        ref={input}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          if (file) void read(file)
        }}
      />
      <Button
        disabled={disabled}
        icon={<FileUp size={15} />}
        loading={loading}
        onClick={() => input.current?.click()}
        title="与 deeplatform 的 data_split 文件相同：dataset 和 train、val、test 文件名列表"
      >
        导入划分草稿
      </Button>
    </>
  )
}
