import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Download,
  FileCode2,
  Loader2,
  Plus,
  Power,
  PowerOff,
  RotateCcw,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "../api/client"
import type { Component } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/common"
import { FileField } from "../components/file-field"
import { LazyCodeEditor } from "../components/lazy-code-editor"
import { categories } from "../lib/format"
import { type ComponentState, componentState } from "../lib/task-support"
import { cn } from "../lib/utils"

const order = [
  "task",
  "model",
  "datafactory",
  "optimizers",
  "schedulers",
  "loss",
  "metric",
  "hook",
  "validate",
  "runtime",
  "others",
]

const originLabels: Record<string, string> = {
  provider: "DeepPlatform",
  uploaded: "已上传",
  builtin: "内置",
}

function orderScopes(scopes: string[]): string[] {
  return [...scopes].sort((a, b) => {
    const ai = order.indexOf(a)
    const bi = order.indexOf(b)
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b)
  })
}

function originLabel(origin: string): string {
  return originLabels[origin] ?? origin
}

export default function ComponentsPage() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["components"],
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const [selected, setSelected] = useState<Component | null>(null)
  const [activeScope, setActiveScope] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [showDeleted, setShowDeleted] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadScope, setUploadScope] = useState("")
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const components = query.data ?? []
  const allScopes = orderScopes([...new Set(components.map((item) => item.scope))])
  const term = search.trim().toLowerCase()
  const visible = components.filter((item) => {
    const state = componentState(item)
    if (state === "deleted" && !showDeleted) return false
    if (!term) return true
    return (
      item.type.toLowerCase().includes(term) ||
      (categories[item.scope] ?? item.scope).toLowerCase().includes(term)
    )
  })
  const scopes = orderScopes([...new Set(visible.map((item) => item.scope))])
  const active = activeScope && scopes.includes(activeScope) ? activeScope : (scopes[0] ?? "")
  const itemsFor = (scope: string) => visible.filter((item) => item.scope === scope)
  const hiddenDeleted = components.some((item) => componentState(item) === "deleted")
  const mutate = useMutation({
    mutationFn: ({ scope, file }: { scope: string; file: File }) => api.uploadComponent(scope, file),
    onSuccess: () => client.invalidateQueries({ queryKey: ["components"] }),
  })
  return (
    <div className="ui-root">
      <PageHeader
        title="组件库"
        description="按用途浏览训练组件；可禁用、恢复或上传自定义组件。"
        actions={
          <Button
            onClick={() => {
              setUploadScope(allScopes[0] ?? "model")
              setUploading(true)
            }}
          >
            <Plus aria-hidden="true" />
            上传组件
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索组件"
            placeholder="搜索组件名称…"
            className="pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <label
          htmlFor="show-deleted-components"
          className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"
        >
          <Checkbox
            id="show-deleted-components"
            checked={showDeleted}
            onChange={(event) => setShowDeleted(event.target.checked)}
          />
          显示已删除
        </label>
      </div>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : !components.length ? (
        <Empty title="暂无可用组件" />
      ) : !scopes.length ? (
        <Empty title={term ? "没有匹配的组件" : hiddenDeleted ? "组件都已删除" : "暂无可用组件"}>
          <p className="text-sm text-muted-foreground">
            {term
              ? "调整搜索词。"
              : hiddenDeleted
                ? "勾选“显示已删除”查看已删除的组件。"
                : "上传组件后再试。"}
          </p>
          {term && (
            <Button variant="outline" onClick={() => setSearch("")}>
              清除搜索
            </Button>
          )}
        </Empty>
      ) : (
        <Tabs value={active} onValueChange={setActiveScope}>
          <TabsList variant="line" aria-label="组件分类" className="w-full justify-start overflow-x-auto">
            {scopes.map((scope) => (
              <TabsTrigger key={scope} value={scope} className="flex-none px-2.5">
                {categories[scope] ?? scope}
                <span className="text-xs text-muted-foreground tabular-nums">{itemsFor(scope).length}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          {scopes.map((scope) => (
            <TabsContent key={scope} value={scope} className="mt-4">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {itemsFor(scope).map((item) => {
                  const state = componentState(item)
                  const references = item.referenced_by ?? 0
                  return (
                    <button
                      type="button"
                      className={cn(
                        "component-item group flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-ring/40 hover:bg-muted/40",
                        state === "deleted" && "border-dashed bg-muted/20",
                      )}
                      key={item.id}
                      onClick={() => setSelected(item)}
                    >
                      <FileCode2
                        className={cn(
                          "mt-0.5 size-4 shrink-0 transition-colors group-hover:text-primary",
                          state === "deleted" ? "text-muted-foreground/60" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="min-w-0 truncate font-mono text-[13px] font-medium">
                            {item.type}
                          </span>
                          <StateBadge state={state} />
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                          <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-normal">
                            {originLabel(item.origin)}
                          </Badge>
                          {references > 0 && <span>被 {references} 个实验引用</span>}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </TabsContent>
          ))}
        </Tabs>
      )}
      {selected && (
        <ComponentDetails
          item={selected}
          onClose={() => setSelected(null)}
          onChanged={(next) => setSelected(next)}
        />
      )}
      {uploading && (
        <Modal
          title="上传组件"
          onClose={() => {
            if (!mutate.isPending) setUploading(false)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={mutate.isPending} onClick={() => setUploading(false)}>
                取消
              </Button>
              <Button
                disabled={!uploadFile || !uploadScope || mutate.isPending}
                title={!uploadFile ? "请选择 Python 文件" : undefined}
                onClick={() => {
                  if (uploadFile && uploadScope)
                    mutate.mutate(
                      { file: uploadFile, scope: uploadScope },
                      {
                        onSuccess: () => {
                          setUploading(false)
                          setUploadFile(null)
                        },
                      },
                    )
                }}
              >
                {mutate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                上传
              </Button>
            </div>
          }
        >
          <ErrorNotice error={mutate.error} />
          <Field>
            <FieldLabel htmlFor="component-scope">组件类别</FieldLabel>
            <NativeSelect
              id="component-scope"
              value={uploadScope || allScopes[0] || "model"}
              onChange={(event) => setUploadScope(event.target.value)}
            >
              {allScopes.map((scope) => (
                <NativeSelectOption key={scope} value={scope}>
                  {categories[scope] ?? scope}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <FileField
            id="component-file"
            label="Python 文件"
            accept=".py"
            file={uploadFile}
            onChange={setUploadFile}
          />
        </Modal>
      )}
    </div>
  )
}

function StateBadge({ state }: { state: ComponentState }) {
  const label = state === "enabled" ? null : state === "disabled" ? "已禁用" : "已删除"
  if (!label) return null
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 px-1.5 text-[10px]",
        state === "disabled"
          ? "border-warning/30 bg-warning/10 text-warning"
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      {label}
    </Badge>
  )
}

function ComponentDetails({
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
  const state = componentState(item)
  const references = item.referenced_by ?? 0
  const restorable = item.origin !== "uploaded"
  const schema = useQuery({
    queryKey: ["component-schema", item.scope, item.type],
    queryFn: ({ signal }) => api.componentSchema(item.scope, item.type, signal),
    staleTime: 300_000,
  })
  const source = useQuery({
    queryKey: ["component-source", item.scope, item.type],
    queryFn: ({ signal }) => api.componentSource(item.scope, item.type, signal),
    enabled: view === "source",
    staleTime: 300_000,
  })
  const setState = useMutation({
    mutationFn: (next: "enabled" | "disabled") => api.setComponentState(item.scope, item.type, next),
    onSuccess: (updated) => {
      void client.invalidateQueries({ queryKey: ["components"] })
      onChanged(updated)
    },
  })
  const remove = useMutation({
    mutationFn: () => api.deleteComponent(item.scope, item.type),
    onSuccess: (removed) => {
      void client.invalidateQueries({ queryKey: ["components"] })
      setConfirmDelete(false)
      if (restorable) onChanged(removed)
      else onClose()
    },
  })
  const restore = useMutation({
    mutationFn: () => api.restoreComponent(item.scope, item.type),
    onSuccess: (updated) => {
      void client.invalidateQueries({ queryKey: ["components"] })
      onChanged(updated)
    },
  })
  const update = useMutation({
    mutationFn: (file: File) => api.updateComponent(item.scope, item.type, file),
    onSuccess: (updated) => {
      setNewHash(updated.source_hash)
      setUpdateFile(null)
      void client.invalidateQueries({ queryKey: ["components"] })
      void client.invalidateQueries({ queryKey: ["component-source", item.scope, item.type] })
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
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setView("detail")}>
              <ArrowLeft aria-hidden="true" />
              返回组件详情
            </Button>
            <Button
              disabled={!source.data}
              onClick={() => {
                if (source.data) downloadSource(source.data.file_name, source.data.source)
              }}
            >
              <Download aria-hidden="true" />
              下载源码
            </Button>
          </div>
        ) : view === "update" ? (
          <div className="flex flex-wrap justify-end gap-2">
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
          </div>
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
                language="text"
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
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        参数
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        类型
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        默认值
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        配置方式
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {params.map((param) => (
                      <TableRow key={param.name}>
                        <TableCell className="px-3 py-2">
                          <code className="font-mono text-xs">{param.name}</code>
                        </TableCell>
                        <TableCell className="px-3 py-2 font-mono text-xs text-muted-foreground">
                          {param.annotation ?? "—"}
                        </TableCell>
                        <TableCell className="px-3 py-2">
                          <code className="font-mono text-xs">
                            {param.has_default ? JSON.stringify(param.default) : "—"}
                          </code>
                        </TableCell>
                        <TableCell className="px-3 py-2 text-muted-foreground">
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

function downloadSource(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/x-python" }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
