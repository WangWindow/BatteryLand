import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, Input, Modal } from "antd"
import { FileUp } from "lucide-react"
import { useRef, useState } from "react"
import { maxModelBytes } from "../../../contracts/http/models"
import { useEnvironmentNotice } from "../../ui/EnvironmentNotice"
import { size } from "../../ui/format"
import { upload } from "./queries"

export function Upload({ onSelect }: { onSelect: (id: string) => void }) {
  const client = useQueryClient()
  const { message } = App.useApp()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const environment = useEnvironmentNotice("inference", () => setFile(undefined), !!file)
  const [name, setName] = useState("")
  const [trusted, setTrusted] = useState(false)
  const save = useMutation({
    mutationFn: upload,
    onSuccess: async (asset) => {
      void client.invalidateQueries({ queryKey: ["runs", "status"] })
      await client.invalidateQueries({ queryKey: ["models"] })
      setFile(undefined)
      onSelect(asset.id)
      if (asset.state === "ready") message.info("文件内容相同，已定位到已有模型。")
    },
  })
  return (
    <>
      <input
        hidden
        ref={input}
        accept=".onnx"
        type="file"
        onChange={(e) => {
          const next = e.currentTarget.files?.[0]
          e.currentTarget.value = ""
          if (!next) return
          if (!next.size || next.size > maxModelBytes || !/\.onnx$/i.test(next.name)) {
            message.error("请选择 32 MiB 以内的非空 .onnx 文件。")
            return
          }
          save.reset()
          setTrusted(false)
          setName(next.name.replace(/\.onnx$/i, "").slice(0, 80))
          setFile(next)
        }}
      />
      <Button icon={<FileUp size={15} />} onClick={() => input.current?.click()}>
        导入 ONNX
      </Button>
      {file && (
        <Modal
          title="登记自定义模型"
          open
          width={530}
          okText="上传并检查"
          cancelText="取消"
          okButtonProps={{ disabled: environment.blocked || !name.trim() || !trusted }}
          onCancel={() => !save.isPending && setFile(undefined)}
          confirmLoading={save.isPending}
          onOk={() => save.mutate({ file, name: name.trim() })}
        >
          {environment.notice}
          <p style={{ overflowWrap: "anywhere" }}>
            {file.name} · {size(file.size)}
          </p>
          <Input
            aria-label="模型名称"
            value={name}
            maxLength={80}
            disabled={save.isPending}
            onChange={(e) => setName(e.target.value)}
            placeholder="模型名称"
          />
          <p className="fine-print">
            上传后将在服务器用 ONNX Runtime 做一次 CPU
            试运行。文件检查无法隔离恶意模型，请只导入自己生成或来源可信的文件。
          </p>
          <Checkbox checked={trusted} onChange={(e) => setTrusted(e.target.checked)} disabled={save.isPending}>
            我确认此模型来源可信，允许在服务器运行
          </Checkbox>
          {save.error && <Alert type="error" title={save.error.message} />}
        </Modal>
      )}
    </>
  )
}
