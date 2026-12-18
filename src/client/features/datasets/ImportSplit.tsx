import { useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button } from "antd"
import { FileUp } from "lucide-react"
import { useRef, useState } from "react"
import type { DatasetDetail, SplitParameters } from "../../../contracts/http/datasets"
import { count } from "../../ui/format"
import { importSplit } from "./manifests"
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
  const read = async (file: File) => {
    setLoading(true)
    try {
      const result = await importSplit(file, data)
      const preview = await cache.fetchQuery(previewQuery(data.version.id, result.parameters))
      if (preview.blockers.length) throw new Error(preview.blockers.join(" "))
      if (preview.assignments.some((row) => result.roles.get(row.id) !== row.role))
        throw new Error("清单中的分配结果与规则、随机种子或当前成员不一致。")
      const totals = preview.counts
      modal.confirm({
        title: "将清单载入划分草稿？",
        content: (
          <>
            <p>
              {result.kind} · {result.name} → {data.version.name} D{data.version.version}
            </p>
            <p>
              训练 {count(totals.train)} · 验证 {count(totals.validation)} · 测试 {count(totals.test)} · 排除{" "}
              {count(totals.excluded)}
            </p>
            {result.kind === "BatteryLife" && (
              <Alert
                type="warning"
                title="旧版清单只记录文件名，无法核对文件摘要和历史标签。清单未列出的成员会被排除。"
              />
            )}
            <p className="fine-print">将替换当前版本的未保存草稿。已有数据集与划分版本保持不变。</p>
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
        title="支持 BatteryLand 清单和原版 BatteryLife train / val / test JSON"
      >
        导入划分草稿
      </Button>
    </>
  )
}
