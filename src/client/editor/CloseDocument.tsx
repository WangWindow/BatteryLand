import { App, Button, Modal } from "antd"
import { useState } from "react"
import type { LocalDocument } from "./documents"

export function CloseDocument({
  doc,
  discard,
  keepOpen,
}: {
  doc: LocalDocument
  discard: () => void
  keepOpen: () => void
}) {
  const [saving, setSaving] = useState(false)
  const { message } = App.useApp()
  async function save() {
    setSaving(true)
    try {
      const result = await doc.save()
      if (doc.dirty) {
        message.warning("另存期间文档又有修改，保留当前编辑。")
        keepOpen()
        return
      }
      message.success(result)
      discard()
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) message.error("另存失败，文件仍保持打开。")
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      title="关闭前另存更改？"
      open
      onCancel={() => {
        if (!saving) keepOpen()
      }}
      closable={!saving}
      footer={
        <>
          <Button disabled={saving} onClick={keepOpen}>
            继续编辑
          </Button>
          <Button disabled={saving} danger onClick={discard}>
            放弃更改
          </Button>
          <Button type="primary" loading={saving} onClick={() => void save()}>
            另存并关闭
          </Button>
        </>
      }
    >
      <p>“{doc.name}” 有未保存的修改。浏览器不支持选择保存位置时会请求下载副本。</p>
    </Modal>
  )
}
