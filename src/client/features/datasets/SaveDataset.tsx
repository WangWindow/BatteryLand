import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Form, Input, Modal, Segmented, Select, Spin } from "antd"
import { FolderPlus } from "lucide-react"
import { useState } from "react"
import type { FileQuery } from "../../../contracts/http/data"
import type { SaveDataset, SavedVersion } from "../../../contracts/http/datasets"
import { request } from "../../api/http"
import { count } from "../../ui/format"
import { InspectionButton, SelectedStats } from "../data/Inspection"
import { selectionQuery } from "../data/queries"
import { datasetsQuery, latestVersions, refreshVersions } from "./queries"

interface Props {
  sourceId: string
  query: FileQuery
  disabled: boolean
  onOpen: (id: string) => void
}

function SaveDialog({ sourceId, query, onOpen, onClose }: Props & { onClose: () => void }) {
  const { message } = App.useApp()
  const cache = useQueryClient()
  const selection = useQuery(selectionQuery(sourceId))
  const versions = useQuery(datasetsQuery)
  const info = selection.data
  const [existing, setExisting] = useState(false)
  const [datasetId, setDatasetId] = useState<string>()
  const [note, setNote] = useState("")
  const [name, setName] = useState("")
  const latest = latestVersions(versions.data ?? [])
  const save = useMutation({
    mutationFn: (input: SaveDataset) =>
      request<SavedVersion>("datasets", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: async (saved) => {
      await refreshVersions(cache, saved.id)
      message.success(`${saved.reused ? "成员和标签未变，复用" : "已保存"}数据版本 ${saved.version}`)
      onClose()
      onOpen(saved.id)
    },
    onError: () => void selection.refetch(),
  })
  const ready = info && info.count > 0 && info.count === info.reviewed && !info.conflicts
  const error = selection.error ?? versions.error ?? save.error
  const submit = () => {
    if (
      !ready ||
      !info ||
      selection.error ||
      selection.isFetching ||
      save.isPending ||
      !(existing ? datasetId : name.trim())
    )
      return
    save.mutate({ sourceId, query, key: info.key, ...(existing ? { datasetId } : { name: name.trim(), note }) })
  }
  return (
    <Modal
      open
      title="保存数据集"
      onCancel={onClose}
      onOk={submit}
      confirmLoading={save.isPending}
      okText="保存并查看划分"
      okButtonProps={{
        disabled: !ready || !!selection.error || selection.isFetching || !(existing ? datasetId : name.trim()),
      }}
    >
      {info ? <SelectedStats info={info} /> : !selection.error && <Spin />}
      {info && info.reviewed < info.count && (
        <Alert
          type="warning"
          title={`还有 ${count(info.count - info.reviewed)} 个文件未建立分析索引`}
          description="请先建立分析索引，或从选择中移出读取失败的文件。"
          action={<InspectionButton id={sourceId} disabled={!info.count} />}
        />
      )}
      {!!info?.conflicts && (
        <Alert
          type="error"
          title={`${count(info.conflicts)} 组相同内容存在不同 EOL 标签`}
          description="在购物车中核对标有“同内容标签冲突”的文件，移出错误副本后再创建。"
        />
      )}
      {info && info.count > info.contents && ready && (
        <p className="fine-print">
          按 SHA-256 去重后保存 {count(info.contents)} 块电芯，跳过 {count(info.count - info.contents)}{" "}
          份重复文件。优先保留有有效标签的副本。源文件和购物车保持不变。
        </p>
      )}
      {info && info.labelledContents < 3 && (
        <p className="fine-print">三组划分至少需要 3 块有 EOL 的独立电芯，也可只建一组。</p>
      )}
      <Form layout="vertical" onFinish={submit}>
        {latest.length > 0 && (
          <Form.Item>
            <Segmented
              value={existing ? "append" : "new"}
              options={[
                { value: "new", label: "新建数据集" },
                { value: "append", label: "追加版本" },
              ]}
              onChange={(mode) => {
                setExisting(mode === "append")
                save.reset()
              }}
            />
          </Form.Item>
        )}
        <Form.Item label={existing ? "选择数据集" : "数据集名称"}>
          {existing ? (
            <Select
              value={datasetId}
              aria-label="选择数据集"
              placeholder="选择已有数据集"
              showSearch={{ optionFilterProp: "label" }}
              options={latest.map((v) => ({ value: v.datasetId, label: `${v.name} · 数据版本 ${v.version}` }))}
              onChange={setDatasetId}
            />
          ) : (
            <Input
              aria-label="数据集名称"
              maxLength={80}
              showCount
              placeholder="例如 0.5 C 恒流充电"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Form.Item>
        {!existing && (
          <Form.Item label="备注">
            <Input.TextArea
              aria-label="数据集备注"
              placeholder="可选，如采集协议、选取依据或实验用途"
              maxLength={2000}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Form.Item>
        )}
      </Form>
      <p className="fine-print">
        版本保留文件摘要和 EOL 来源，包含无标签文件。PKL 仍从原始目录读取。
        {existing && "追加版本仅包含当前选择，不会自动合并旧版成员。"}
      </p>
      {error && <Alert type="error" title={error.message} />}
    </Modal>
  )
}

export function SaveDatasetButton(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="primary" icon={<FolderPlus size={15} />} disabled={props.disabled} onClick={() => setOpen(true)}>
        保存数据集
      </Button>
      {open && <SaveDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}
