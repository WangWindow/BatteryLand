import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FileCode2,
  Loader2,
  Power,
  PowerOff,
  RotateCcw,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { api } from "@/api/client"
import type { Component } from "@/api/types"
import { ErrorNotice, Loading, Modal } from "@/components/common"
import { FileField } from "@/components/file-field"
import { LazyCodeEditor } from "@/components/lazy-code-editor"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { downloadText } from "@/lib/download"
import { categories } from "@/lib/format"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { componentState } from "@/lib/task-support"
import { originLabel } from "./model"
import { StateBadge } from "./state-badge"

/** Clipboard API with a synchronous fallback for non-secure contexts and jsdom. */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fall through to the selection-based copy.
    }
  }
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.position = "fixed"
  area.style.opacity = "0"
  document.body.appendChild(area)
  area.select()
  try {
    document.execCommand?.("copy")
  } catch {
    // The fallback is best-effort; the inline confirmation still reports the attempt.
  } finally {
    area.remove()
  }
}

export function ComponentDetails({
  item,
  onClose,
  onChanged,
}: {
  item: Component
  onClose: () => void
  onChanged: (item: Component) => void
}) {
  const client = useQueryClient()
  const [view, setView] = useState<"detail" | "source" | "update">("detail")
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [updateFile, setUpdateFile] = useState<File | null>(null)
  const [newHash, setNewHash] = useState<string | null>(null)
  const [copiedType, setCopiedType] = useState<string | null>(null)
  const copied = copiedType === item.type
  const copiedTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])
  async function copyName() {
    await copyText(item.type)
    setCopiedType(item.type)
    window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCopiedType(null), 2000)
  }
  const state = componentState(item)
  const references = item.referenced_by ?? 0
  const restorable = item.origin !== "uploaded"
  const schema = useQuery({
    queryKey: qk.componentSchema(item.scope, item.type),
    queryFn: ({ signal }) => api.componentSchema(item.scope, item.type, signal),
    staleTime: 300_000,
  })
  const source = useQuery({
    queryKey: qk.componentSource(item.scope, item.type),
    queryFn: ({ signal }) => api.componentSource(item.scope, item.type, signal),
    enabled: view === "source",
    staleTime: 300_000,
  })
  const setState = useMutation({
    mutationFn: (next: "enabled" | "disabled") => api.setComponentState(item.scope, item.type, next),
    onSuccess: (updated) => {
      void invalidateQueries(client, qk.components())
      onChanged(updated)
    },
  })
  const remove = useMutation({
    mutationFn: () => api.deleteComponent(item.scope, item.type),
    onSuccess: (removed) => {
      void invalidateQueries(client, qk.components())
      setConfirmDelete(false)
      if (restorable) onChanged(removed)
      else onClose()
    },
  })
  const restore = useMutation({
    mutationFn: () => api.restoreComponent(item.scope, item.type),
    onSuccess: (updated) => {
      void invalidateQueries(client, qk.components())
      onChanged(updated)
    },
  })
  const update = useMutation({
    mutationFn: (file: File) => api.updateComponent(item.scope, item.type, file),
    onSuccess: (updated) => {
      setNewHash(updated.source_hash)
      setUpdateFile(null)
      void invalidateQueries(client, qk.components())
      void invalidateQueries(client, qk.componentSource(item.scope, item.type))
      onChanged(updated)
    },
  })
  const data = schema.data ?? item.schema ?? {}
  const params = Array.isArray(data.params)
    ? (data.params as {
        name: string
        annotation?: string | null
        required?: boolean
        default?: unknown
        has_default?: boolean
      }[])
    : []
  const busy = setState.isPending || remove.isPending || restore.isPending
  const title =
    view === "source" ? `源码：${item.type}` : view === "update" ? `更新源码：${item.type}` : item.type

  return (
    <Modal
      title={title}
      onClose={() => {
        if (busy || update.isPending) return
        onClose()
      }}
      wide
      footer={
        view === "source" ? (
          <>
            <Button variant="outline" onClick={() => setView("detail")}>
              <ArrowLeft aria-hidden="true" />
              返回组件详情
            </Button>
            <Button
              disabled={!source.data}
              onClick={() => {
                if (source.data) downloadText(source.data.file_name, source.data.source, "text/x-python")
              }}
            >
              <Download aria-hidden="true" />
              下载源码
            </Button>
          </>
        ) : view === "update" ? (
          <>
            <Button
              variant="outline"
              disabled={update.isPending}
              onClick={() => {
                setView("detail")
                setNewHash(null)
              }}
            >
              <ArrowLeft aria-hidden="true" />
              返回组件详情
            </Button>
            <Button
              disabled={!updateFile || update.isPending}
              title={!updateFile ? "请选择新的 Python 文件" : undefined}
              onClick={() => {
                if (updateFile) update.mutate(updateFile)
              }}
            >
              {update.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              更新源码
            </Button>
          </>
        ) : undefined
      }
    >
      {view === "source" ? (
        <>
          <ErrorNotice error={source.error} />
          {source.isPending ? (
            <Loading label="正在读取源码" />
          ) : source.data ? (
            <>
              <p className="font-mono text-xs break-all text-muted-foreground">
                {source.data.file_name} · {source.data.source_hash}
              </p>
              <LazyCodeEditor
                ariaLabel="组件源码只读预览"
                fallbackHeight="min(55vh, 560px)"
                height="min(55vh, 560px)"
                language="python"
                readOnly
                value={source.data.source}
              />
            </>
          ) : null}
        </>
      ) : view === "update" ? (
        <>
          <p className="text-sm text-muted-foreground">
            当前源码哈希{" "}
            <code className="font-mono text-xs break-all text-foreground">{item.source_hash}</code>
            。更新后立即生效，已保存的实验草稿仍引用该组件。
          </p>
          <FileField
            id="component-update-file"
            label="新的 Python 文件"
            accept=".py"
            file={updateFile}
            onChange={setUpdateFile}
          />
          <ErrorNotice error={update.error} />
          {newHash && (
            <Alert>
              <CheckCircle2 aria-hidden="true" />
              <AlertDescription>
                源码已更新，新的哈希：
                <code className="ml-1 font-mono text-xs break-all text-foreground">{newHash}</code>
              </AlertDescription>
            </Alert>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{categories[item.scope] ?? item.scope}</Badge>
            <Badge variant="secondary">{originLabel(item.origin)}</Badge>
            <StateBadge state={state} />
            {references > 0 && (
              <span className="text-xs text-muted-foreground">被 {references} 个实验引用</span>
            )}
          </div>
          {confirmDelete ? (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-col gap-3">
                <p>
                  确定删除组件“{item.type}”吗？
                  {restorable
                    ? "它是内置组件，删除后可在“显示已删除”中恢复。"
                    : "它会被永久删除，无法恢复；如需继续使用，请重新上传源码。"}
                </p>
                {references > 0 && (
                  <p>有 {references} 个已保存的实验草稿引用它；删除后这些草稿在校验时会提示组件已删除。</p>
                )}
                <span className="flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    {remove.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                    删除组件
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </Button>
                </span>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void copyName()}>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? "已复制组件名" : "复制组件名"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setView("source")}>
                <FileCode2 aria-hidden="true" />
                查看源码
              </Button>
              {item.origin === "uploaded" && state !== "deleted" && (
                <Button variant="outline" size="sm" onClick={() => setView("update")}>
                  <Upload aria-hidden="true" />
                  更新源码
                </Button>
              )}
              {state !== "deleted" && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setState.mutate(state === "disabled" ? "enabled" : "disabled")}
                >
                  {setState.isPending ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : state === "disabled" ? (
                    <Power aria-hidden="true" />
                  ) : (
                    <PowerOff aria-hidden="true" />
                  )}
                  {state === "disabled" ? "启用" : "禁用"}
                </Button>
              )}
              {state === "deleted" ? (
                restorable && (
                  <Button size="sm" disabled={busy} onClick={() => restore.mutate()}>
                    {restore.isPending ? (
                      <Loader2 className="animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw aria-hidden="true" />
                    )}
                    恢复
                  </Button>
                )
              ) : (
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 aria-hidden="true" />
                  删除
                </Button>
              )}
            </div>
          )}
          <ErrorNotice error={setState.error ?? restore.error ?? remove.error} />
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">构造参数</h3>
            <ErrorNotice error={schema.error} />
            {schema.isPending && !item.schema ? (
              <Loading />
            ) : params.length ? (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>参数</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead>默认值</TableHead>
                      <TableHead>配置方式</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {params.map((param) => (
                      <TableRow key={param.name}>
                        <TableCell>
                          <code className="font-mono text-xs">{param.name}</code>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {param.annotation ?? "—"}
                        </TableCell>
                        <TableCell>
                          <code className="font-mono text-xs">
                            {param.has_default ? JSON.stringify(param.default) : "—"}
                          </code>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {param.required ? "必填" : "可选"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">没有公开构造参数。</p>
            )}
          </section>
          {item.scope === "model" && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold">模型权重</h3>
              <p className="text-sm text-muted-foreground">
                此模型的权重统一在{" "}
                <Link
                  to={`/weights?component=${encodeURIComponent(item.id)}`}
                  className="text-primary hover:underline"
                >
                  模型权重
                </Link>{" "}
                页面管理。
              </p>
            </section>
          )}
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="group -ml-2 text-muted-foreground">
                <ChevronDown
                  className="transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden="true"
                />
                技术详情（JSON）
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2">
              <LazyCodeEditor
                ariaLabel="组件登记数据 JSON 只读预览"
                fallbackHeight="420px"
                height="420px"
                language="json"
                readOnly
                value={JSON.stringify({ ...item, schema: schema.data ?? item.schema })}
              />
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </Modal>
  )
}
