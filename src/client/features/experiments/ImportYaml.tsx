import { App, Button } from "antd"
import { Upload } from "lucide-react"
import { useRef } from "react"
import { yamlLimit } from "../../../contracts/http/experiments"
import type { Local } from "./document"

export function ImportYaml({ onOpen }: { onOpen: (draft: Local) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const { message } = App.useApp()
  async function read(file: File) {
    if (file.size > yamlLimit * 4) return message.error(`配置文件过大。最多支持 ${yamlLimit.toLocaleString()} 个字符。`)
    try {
      const yaml = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      if (!yaml.trim() || yaml.length > yamlLimit) throw new Error()
      onOpen({ name: file.name.replace(/\.(ya?ml|json)$/i, "").slice(0, 80), yaml })
    } catch {
      message.error(`请导入非空的 UTF-8 配置，最多 ${yamlLimit.toLocaleString()} 个字符。`)
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".yaml,.yml,.json"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ""
          if (file) void read(file)
        }}
      />
      <Button
        className="sub-action"
        title="导入配置"
        icon={<Upload size={15} />}
        onClick={() => input.current?.click()}
      >
        <span className="action-label">导入配置</span>
      </Button>
    </>
  )
}
