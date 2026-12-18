import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Modal, Progress, Space } from "antd"
import { FilePlus2, FolderUp } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { checkUpload, type UploadStatus } from "../../../contracts/http/uploads"
import { request } from "../../api/http"
import { count, size } from "../../ui/format"
import {
  buildPlan,
  cancelTransfer,
  prepareFiles,
  transfer,
  type UploadProgress,
  type UploadSelection,
} from "./transfer"

interface Props {
  onCancel: () => void
  onBack: () => void
  onAdded: (id: string) => void
}

export default function UploadDialog({ onCancel, onAdded, onBack }: Props) {
  const { message, modal } = App.useApp()
  const cache = useQueryClient()
  const directory = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController | null>(null)
  const [selected, setSelected] = useState<UploadSelection>()
  const [name, setName] = useState("")
  const [group, setGroup] = useState("")
  const [progress, setProgress] = useState<UploadProgress>()
  const plan = useMemo(() => selected && buildPlan(selected, name, group), [selected, name, group])
  const bytes = plan?.files.reduce((n, file) => n + file.bytes, 0) ?? 0
  const groups = new Map<string, number>()
  for (const file of plan?.files ?? []) groups.set(file.group, (groups.get(file.group) ?? 0) + 1)
  const status = useQuery({
    queryKey: ["uploads"],
    queryFn: ({ signal }) => request<UploadStatus>("uploads", { signal }),
    staleTime: 0,
    enabled: !progress,
  })
  const pending = status.data?.pending
  const issue = plan
    ? selected?.flat && !group.trim()
      ? "请填写 PKL 文件所属的数据分组。"
      : (checkUpload(plan, status.data?.windows) ??
        (bytes > (status.data?.available ?? Infinity) ? "可用空间不足。已有服务器目录可直接登记。" : ""))
    : ""
  const cancel = useMutation({
    mutationFn: cancelTransfer,
    onSettled: () => void status.refetch(),
    onError: (error: Error) => void message.error(error.message),
  })
  const upload = useMutation({
    mutationFn: async () => {
      if (!plan || !selected || issue) throw new Error("请核对上传文件。")
      const abort = new AbortController()
      controller.current = abort
      setProgress({ file: "", index: 0, sent: 0, finishing: false })
      return transfer(selected, plan, abort.signal, setProgress)
    },
    onSuccess: async ({ id }) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["library"] }),
        cache.invalidateQueries({ queryKey: ["catalog", ""] }),
        cache.invalidateQueries({ queryKey: ["source-matches"] }),
      ])
      message.success("上传并登记完成，文件内容尚未解析")
      onAdded(id)
    },
    onError: () => {
      if (controller.current?.signal.aborted) {
        message.info("已取消上传")
        upload.reset()
      }
      void status.refetch()
    },
    onSettled: () => {
      controller.current = null
      setProgress(undefined)
      void cache.invalidateQueries({ queryKey: ["logs"] })
    },
  })
  useEffect(() => {
    if (!upload.isPending) return
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [upload.isPending])
  function choose(input: HTMLInputElement, flat: boolean) {
    const files = Array.from(input.files ?? [])
    input.value = ""
    if (!files.length) return
    const next = prepareFiles(files, flat)
    setSelected(next)
    setName(next.name.slice(0, 80))
    setGroup(next.group)
    upload.reset()
  }
  const close = () => {
    if (!upload.isPending) return onCancel()
    if (progress?.finishing) return
    modal.confirm({
      title: "取消本次上传？",
      content: "将清理未完成的服务器副本，本机原始文件不会改动。",
      okText: "取消上传",
      cancelText: "继续上传",
      onOk: () => controller.current?.abort(),
    })
  }
  return (
    <Modal
      open
      title="上传 BatteryLife 数据"
      width={570}
      keyboard={!upload.isPending}
      mask={{ closable: !upload.isPending }}
      closable={!upload.isPending}
      onCancel={close}
      footer={
        <Space wrap>
          {!upload.isPending && (
            <Button type="text" onClick={onBack}>
              改用服务器目录
            </Button>
          )}
          <Button onClick={close} disabled={progress?.finishing}>
            {upload.isPending ? "取消上传" : "取消"}
          </Button>
          <Button
            type="primary"
            loading={upload.isPending}
            disabled={!plan || !!issue || !status.data || !!pending || !!status.error}
            onClick={() => upload.mutate()}
          >
            上传并登记
          </Button>
        </Space>
      }
    >
      <input
        type="file"
        aria-label="本机 BatteryLife 目录"
        ref={directory}
        hidden
        multiple
        onChange={(e) => choose(e.target, false)}
      />
      <input
        type="file"
        aria-label="本机电芯和标签"
        ref={picker}
        hidden
        accept=".pkl,.json"
        multiple
        onChange={(e) => choose(e.target, true)}
      />
      {progress ? (
        <div className="register-form" role="status">
          <h2>
            {progress.finishing
              ? "正在核对标签并建立目录索引"
              : `正在上传 ${count(progress.index + 1)} / ${count(selected?.files.length ?? 0)}`}
          </h2>
          <Progress percent={Math.floor((100 * progress.sent) / bytes)} status="active" />
          <p className="truncate">{progress.file}</p>
          <p>
            {size(progress.sent)} / {size(bytes)} · 上传期间请保持页面打开。
          </p>
        </div>
      ) : pending ? (
        <Alert
          type="warning"
          title={`检测到未完成的上传 · ${pending.name}`}
          description={`已接收 ${size(pending.received)} / ${size(pending.bytes)}。请在原页面继续，或清理后重新上传。`}
          action={
            <Button
              loading={cancel.isPending}
              onClick={() =>
                modal.confirm({
                  title: "清理未完成的上传？",
                  content: "其他页面正在进行的这次上传也会中止。",
                  okText: "清理副本",
                  cancelText: "取消",
                  onOk: () => cancel.mutate(pending.id),
                })
              }
            >
              清理
            </Button>
          }
        />
      ) : (
        <div className="register-form">
          <Space wrap>
            <Button
              icon={<FolderUp size={15} />}
              onClick={() => {
                if (!directory.current) return
                directory.current.webkitdirectory = true
                directory.current.click()
              }}
            >
              选择本机目录
            </Button>
            <Button icon={<FilePlus2 size={15} />} onClick={() => picker.current?.click()}>
              选择单组文件
            </Button>
            {status.data && <span className="context">可用 {size(status.data.available)}</span>}
          </Space>
          <p>目录按“分组 / *.pkl”和“Life labels / *_labels.json”读取。单组可选多个 PKL 和对应标签。</p>
          {selected && plan && (
            <>
              <div className="upload-fields">
                <label htmlFor="upload-name">
                  数据源名称
                  <Input
                    id="upload-name"
                    maxLength={80}
                    value={name}
                    placeholder="为本次上传命名"
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {selected.flat && (
                  <label htmlFor="upload-group">
                    分组名称
                    <Input
                      id="upload-group"
                      value={group}
                      maxLength={255}
                      placeholder="例如 CALCE"
                      onChange={(e) => setGroup(e.target.value)}
                    />
                  </label>
                )}
              </div>
              <p>
                拟上传 {count(plan.files.length)} 份文件 · {size(bytes)}
                {selected.omitted > 0 && ` · 已跳过 ${count(selected.omitted)} 份不匹配的文件`}
              </p>
              <div className="selection-groups">
                {[...groups].map(([key, n]) => (
                  <span key={key}>
                    {key || "未指定分组"} <b>{count(n)}</b>
                  </span>
                ))}
              </div>
              {selected.flat && group.trim() && (
                <p>
                  分组标签文件名应为 <code>{group.trim()}_labels.json</code>。
                </p>
              )}
              {issue && <Alert type="warning" title={issue} />}
            </>
          )}
          <p className="fine-print">副本保存在服务端持久目录。查看曲线或建立分析索引时会解析 PKL，请只上传可信文件。</p>
          {upload.error && <Alert type="error" title={upload.error.message} />}
        </div>
      )}
      {status.error && (
        <Alert
          type="error"
          title={status.error.message}
          action={<Button onClick={() => void status.refetch()}>重试</Button>}
        />
      )}
    </Modal>
  )
}
