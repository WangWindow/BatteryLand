import { App, Button } from "antd"
import { Download } from "lucide-react"
import { useState } from "react"
import { requestResponse } from "../api/http"

export function DownloadFile({
  path,
  name,
  label = "下载",
  primary = false,
}: {
  path: string
  name: string
  label?: string
  primary?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const { message } = App.useApp()
  async function download() {
    setBusy(true)
    try {
      const res = await requestResponse(path)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = name
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (error) {
      message.error(error instanceof Error ? error.message : "下载失败，请检查连接。")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      type={primary ? "primary" : "default"}
      aria-label={`${label} ${name}`}
      loading={busy}
      icon={<Download size={14} />}
      onClick={() => void download()}
    >
      {label}
    </Button>
  )
}
