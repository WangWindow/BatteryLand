import { App } from "antd"
import type { editor } from "monaco-editor"
import { useEffect, useEffectEvent, useState } from "react"

const maxFileSize = 4 * 1024 * 1024

/** The text model belongs to the tab and survives mounting a different view. */
export class LocalDocument {
  readonly id = crypto.randomUUID()
  model?: editor.ITextModel
  view?: editor.ICodeEditorViewState
  savedVersion = 1

  constructor(
    readonly name: string,
    public saved: string,
  ) {}

  get dirty() {
    return this.model !== undefined && this.model.getAlternativeVersionId() !== this.savedVersion
  }
}

export function useDocuments(activate: (id: string) => void) {
  const { message, modal } = App.useApp()
  const [docs, setDocs] = useState<LocalDocument[]>([])
  const [modified, setModified] = useState(new Set<string>())

  function add(doc: LocalDocument) {
    setDocs((current) => [...current, doc])
    activate(doc.id)
  }
  function track(doc: LocalDocument) {
    setModified((current) => {
      if (current.has(doc.id) === doc.dirty) return current
      const next = new Set(current)
      if (doc.dirty) next.add(doc.id)
      else next.delete(doc.id)
      return next
    })
  }
  function close(doc: LocalDocument) {
    const discard = () => {
      doc.model?.dispose()
      doc.model = undefined
      track(doc)
      setDocs((current) => current.filter((item) => item !== doc))
    }
    if (!doc.dirty) return discard()
    modal.confirm({
      title: "放弃未保存的更改？",
      content: `“${doc.name}” 的更改尚未另存。关闭后将丢失本次修改。`,
      okText: "放弃更改",
      okButtonProps: { danger: true },
      cancelText: "返回编辑",
      onOk: discard,
    })
  }
  async function open(files: File[]) {
    for (const file of files) {
      if (file.size > maxFileSize) {
        message.warning(`${file.name} 超过 4 MiB，暂不支持整份打开。`)
        continue
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
        if (text.includes("\0")) throw new Error()
        add(new LocalDocument(file.name, text))
      } catch {
        message.error(`无法读取 ${file.name}，请选择 UTF-8 文本文件。`)
      }
    }
  }

  const drop = useEffectEvent((event: DragEvent) => {
    if (!event.dataTransfer?.files.length) return
    event.preventDefault()
    void open(Array.from(event.dataTransfer.files))
  })
  useEffect(() => {
    const allow = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
    }
    window.addEventListener("dragover", allow)
    window.addEventListener("drop", drop)
    return () => {
      window.removeEventListener("dragover", allow)
      window.removeEventListener("drop", drop)
    }
  }, [])

  useEffect(() => {
    if (!modified.size) return
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", protect)
    return () => window.removeEventListener("beforeunload", protect)
  }, [modified])
  return { docs, modified, open, close, track, create: () => add(new LocalDocument("未命名.txt", "")) }
}

interface LocalSaveWindow extends Window {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
}

/** Write only through the browser's explicit save dialog, with a download fallback. */
export async function saveCopy(name: string, text: string) {
  const browser: LocalSaveWindow = window
  if (browser.showSaveFilePicker) {
    const handle = await browser.showSaveFilePicker({ suggestedName: name })
    const file = await handle.createWritable()
    await file.write(text)
    await file.close()
    return "已另存文件"
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return "已请求下载副本，原文件未改动"
}
