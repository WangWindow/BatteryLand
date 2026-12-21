import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Spin } from "antd"
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { requestResponse } from "../../api/http"
import { openSettings } from "../../workbench/settingsLocation"
import { netronQuery } from "../environments/netron"

interface Model {
  path: string
  name: string
  dark: boolean
}

type Props = Model & { onClose: () => void }

function Viewer({ path, name, dark, onClose }: Props) {
  const close = useEffectEvent(onClose)
  const frame = useRef<HTMLIFrameElement>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  useLayoutEffect(() => {
    const controller = new AbortController()
    let connection: MessagePort | undefined
    const timeout = window.setTimeout(() => setError("Netron 启动超时，请检查安装状态后重新打开。"), 20_000)
    async function receive(event: MessageEvent) {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== "null" ||
        event.data !== "batteryland:netron-ready"
      )
        return
      const port = event.ports[0]
      if (!port) return
      connection = port
      port.onmessage = ({ data }) => {
        if (controller.signal.aborted) return
        if (data?.type === "close") close()
        if (typeof data === "string" && data) setError(`Netron 无法解析此模型。${data.slice(0, 450)}`)
      }
      window.clearTimeout(timeout)
      window.removeEventListener("message", receive)
      try {
        const response = await requestResponse(path, { signal: controller.signal })
        const blob = await response.blob()
        if (!controller.signal.aborted) {
          port.postMessage(new File([blob], name))
          setLoading(false)
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "模型读取失败。")
        port.close()
      }
    }
    window.addEventListener("message", receive)
    return () => {
      window.removeEventListener("message", receive)
      controller.abort()
      connection?.close()
      window.clearTimeout(timeout)
    }
  }, [path, name])
  if (error) return <Alert type="error" showIcon title={error} />
  return (
    <div className="artifact-view">
      {loading && (
        <div className="artifact-loading">
          <Spin />
          正在打开模型…
        </div>
      )}
      <iframe
        ref={frame}
        style={{ colorScheme: dark ? "dark" : "light" }}
        title={`Netron · ${name}`}
        sandbox="allow-scripts"
        src="/api/tools/netron/viewer/index.html"
      />
    </div>
  )
}

export function NetronPreview({ onClose, ...model }: Props) {
  const tool = useQuery(netronQuery)
  if (tool.isError) return <Alert type="error" showIcon title={tool.error.message} />
  if (!tool.data) return <Spin />
  if (!tool.data.installed)
    return (
      <Empty
        description={
          tool.data.damaged ? "Netron 安装包损坏，请重新安装。" : "尚未安装 Netron。安装后可以在此预览模型。"
        }
      >
        <Button
          type="primary"
          onClick={() => {
            onClose()
            openSettings("tools")
          }}
        >
          管理可选工具
        </Button>
      </Empty>
    )
  return <Viewer key={model.path} {...model} onClose={onClose} />
}
