import { useMutation, useQueryClient } from "@tanstack/react-query"
import { App, Button, Dropdown } from "antd"
import { ChevronDown, Package } from "lucide-react"
import type { ExportOptions, Precision } from "../../../contracts/http/models"
import type { RunDetail } from "../../../contracts/http/runs"
import { type SourceModel, weightLabel } from "../../../contracts/http/transfer"
import { useEnvironmentCheck } from "../../ui/EnvironmentNotice"
import { convert } from "./queries"

export function Export({ run, onOpen }: { run: RunDetail | SourceModel; onOpen: (id: string) => void }) {
  const client = useQueryClient()
  const check = useEnvironmentCheck()
  const { message, modal } = App.useApp()
  const submit = useMutation({
    mutationFn: (options: ExportOptions) => convert(run.id, options),
    onError: (error) => void message.error(error.message),
    onSuccess: (asset) => {
      void client.invalidateQueries({ queryKey: ["runs", "status"] })
      void client.invalidateQueries({ queryKey: ["models"] })
      onOpen(asset.id)
    },
  })
  // 导出读取 deeplatform 保存在实验目录里的 checkpoint/
  const checkpoints: { name: "checkpoint"; epoch: number }[] =
    "weights" in run
      ? run.weights.flatMap((w) => (w.name === "checkpoint" ? [{ name: w.name, epoch: w.epoch }] : []))
      : run.artifacts.some((file) => file.name === "checkpoint/model.safetensors")
        ? [{ name: "checkpoint", epoch: run.bestEpoch ?? run.epoch }]
        : []
  async function convertChecked(options: ExportOptions) {
    if (check.isPending || !(await check.mutateAsync({ purpose: "training" }))) return
    const model = run.config.extensions?.model
    if (!model) return submit.mutate(options)
    modal.confirm({
      title: "确认信任模型源码并导出？",
      content: (
        <p>
          服务器将使用 NVIDIA 显卡重建 {model.type}，并以服务器账户权限执行已归档的 Python 代码。源码 SHA-256 为{" "}
          <code style={{ overflowWrap: "anywhere" }}>{model.digest}</code>。
        </p>
      ),
      okText: "信任并导出",
      cancelText: "取消",
      onOk: () => submit.mutate({ ...options, trusted_model_sha256: model.digest }),
    })
  }
  const items = (precision: Precision) =>
    checkpoints.map(({ name: checkpoint, epoch }) => ({
      key: `${precision}-${checkpoint}`,
      label: weightLabel(epoch),
      onClick: () => convertChecked({ checkpoint, precision, edge_device_type: "cpu" }),
    }))
  return (
    <Dropdown
      trigger={["click"]}
      menu={{
        items: [
          { type: "group", key: "fp32", label: "FP32", children: items("fp32") },
          { type: "divider" },
          { type: "group", key: "fp16", label: "FP16", children: items("fp16") },
          { type: "divider" },
          { type: "group", key: "int8", label: "INT8", children: items("int8") },
        ],
      }}
    >
      <Button icon={<Package size={15} />} loading={submit.isPending || check.isPending}>
        导出 CPU 推理包 <ChevronDown size={13} />
      </Button>
    </Dropdown>
  )
}
