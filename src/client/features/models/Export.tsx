import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { App, Button, Dropdown } from "antd"
import { ChevronDown, Package } from "lucide-react"
import { exportProfiles, hasExportInputs } from "../../../contracts/compute/components/catalog"
import { checkpointName, deployment, type ExportOptions, type ModelAsset } from "../../../contracts/http/models"
import type { RunDetail } from "../../../contracts/http/runs"
import type { SourceModel } from "../../../contracts/http/transfer"
import { useEnvironmentCheck } from "../../ui/EnvironmentNotice"
import { registryQuery } from "../components/queries"
import { convert, modelsQuery } from "./queries"

export function Export({ run, onOpen }: { run: RunDetail | SourceModel; onOpen: (id: string) => void }) {
  const client = useQueryClient()
  const check = useEnvironmentCheck()
  const catalog = useQuery(registryQuery)
  const { message, modal } = App.useApp()
  const submit = useMutation({
    mutationFn: (options: ExportOptions) => convert(run.id, options, "imported" in run && !!run.imported),
    onError: (error) => void message.error(error.message),
    onSuccess: async (asset) => {
      await client.cancelQueries({ queryKey: modelsQuery.queryKey })
      client.setQueryData(modelsQuery.queryKey, (items = []) =>
        items.some((item) => item.id === asset.id)
          ? items.map((item) => (item.id === asset.id ? asset : item))
          : [asset, ...items],
      )
      if (asset.state === "ready") message.success("已定位到已有的 ONNX 模型")
      void client.invalidateQueries({ queryKey: ["runs", "status"] })
      void client.invalidateQueries({ queryKey: ["models"] })
    },
  })
  const reveal = { onSuccess: (asset: ModelAsset) => onOpen(asset.id) }
  const available =
    "weights" in run
      ? run.weights.some((weight) => weight.name === checkpointName)
      : run.artifacts.some((file) => file.name === "checkpoint/model.safetensors")
  if (!available) return null
  const profiles = exportProfiles(catalog.data)
  const reason =
    catalog.error?.message ??
    (!profiles.length
      ? "请在组件库启用 ONNX 导出任务。"
      : !hasExportInputs(run.config, catalog.data)
        ? "当前导出器不支持此训练数据的输入布局。"
        : undefined)
  async function convertChecked(options: ExportOptions) {
    if (check.isPending || !(await check.mutateAsync({ purpose: "training" }))) return
    const model = run.config.extensions?.model
    if (!model) return submit.mutate(options, reveal)
    modal.confirm({
      title: "确认信任模型源码并导出？",
      content: (
        <p>
          将以服务器账户权限执行归档的 {model.type} 源码。SHA-256{" "}
          <code style={{ overflowWrap: "anywhere" }}>{model.digest}</code>。
        </p>
      ),
      okText: "信任并导出",
      cancelText: "取消",
      onOk: () => submit.mutate({ ...options, trusted_model_sha256: model.digest }, reveal),
    })
  }
  return (
    <Dropdown
      trigger={["click"]}
      disabled={!!reason || catalog.isPending}
      menu={{
        items: profiles.map(({ precision, targets }) => ({
          key: precision,
          label: `${precision.toUpperCase()} · ${targets.map((target) => deployment[target].label).join(" / ")}`,
          onClick: () => void convertChecked({ checkpoint: checkpointName, precision }),
        })),
      }}
    >
      <Button
        title={reason}
        disabled={!!reason}
        icon={<Package size={15} />}
        loading={catalog.isPending || submit.isPending || check.isPending}
      >
        导出 ONNX <ChevronDown size={13} />
      </Button>
    </Dropdown>
  )
}
