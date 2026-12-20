import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Popconfirm, Space, Spin } from "antd"
import { Download, FolderOpen, Trash2 } from "lucide-react"
import { useRef } from "react"
import type { NetronStatus } from "../../../contracts/http/netron"
import { request } from "../../api/http"
import { size } from "../../ui/format"
import { netronQuery } from "./netron"

export default function OptionalTools() {
  const query = useQuery(netronQuery)
  const cache = useQueryClient()
  const { message } = App.useApp()
  const file = useRef<HTMLInputElement>(null)
  const change = useMutation({
    mutationKey: netronQuery.queryKey,
    mutationFn: (action: "install" | "remove" | File) =>
      request<NetronStatus>(
        "tools/netron",
        action instanceof File ? { method: "PUT", body: action } : { method: action === "install" ? "POST" : "DELETE" },
      ),
    onSuccess: (status) => {
      cache.setQueryData(netronQuery.queryKey, status)
      void message.success(status.installed ? "已安装 Netron，可在运行产物中预览模型。" : "已卸载 Netron。")
    },
  })
  const status = query.data
  if (query.isError)
    return (
      <Alert
        type="error"
        showIcon
        title={query.error.message}
        action={<Button onClick={() => void query.refetch()}>重试</Button>}
      />
    )
  if (!status) return <Spin />
  const { installed, damaged } = status
  return (
    <>
      <div className="setting-row">
        <div>
          <h2>Netron · 模型预览</h2>
          <p>
            {status.version} · {size(status.bytes)} · {installed ? "已安装" : damaged ? "安装包损坏" : "未安装"}
          </p>
          <p className="fine-print">在运行产物中查看 ONNX 计算图或 safetensors 权重的张量名称和形状。模型留在本机。</p>
          <p className="fine-print">
            工具单独保存在计算目录，不会修改 Python 环境。
            {!installed && (
              <>
                在线安装从 PyPI 获取资源。离线安装请选择 <code>{status.filename}</code>。
              </>
            )}
          </p>
        </div>
        {installed ? (
          <Popconfirm
            title="卸载 Netron？"
            description="仅移除预览工具，模型和运行产物都会保留。"
            onConfirm={() => change.mutate("remove")}
            okText="卸载"
            cancelText="取消"
          >
            <Button danger loading={change.isPending} icon={<Trash2 size={15} />}>
              卸载
            </Button>
          </Popconfirm>
        ) : (
          <Space wrap>
            <Button
              type="primary"
              loading={change.isPending && change.variables === "install"}
              disabled={change.isPending}
              onClick={() => change.mutate("install")}
              icon={<Download size={15} />}
            >
              {damaged ? "重新安装" : "安装 Netron"}
            </Button>
            <Button
              disabled={change.isPending}
              loading={change.isPending && change.variables instanceof File}
              icon={<FolderOpen size={15} />}
              onClick={() => file.current?.click()}
            >
              离线导入
            </Button>
            <input
              hidden
              type="file"
              ref={file}
              accept=".whl"
              onChange={(event) => {
                const pack = event.target.files?.[0]
                if (pack) change.mutate(pack)
                event.target.value = ""
              }}
            />
          </Space>
        )}
      </div>
      {change.isError && <Alert type="error" showIcon title={change.error.message} />}
    </>
  )
}
