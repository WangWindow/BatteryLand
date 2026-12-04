import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, Download, FileCode2, Loader2, Plus, Upload } from "lucide-react"
import { useRef, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { api, download } from "../api/client"
import type { Component } from "../api/types"
import { CodeEditor } from "../components/code-editor"
import { Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/common"
import { categories } from "../lib/format"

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

function FileField({
  id,
  label,
  accept,
  file,
  onChange,
}: {
  id: string
  label: string
  accept: string
  file: File | null
  onChange: (file: File | null) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()}>
          选择文件
        </Button>
        <span className={cn("text-sm", file ? "text-foreground" : "text-muted-foreground")}>
          {file?.name ?? "未选择文件"}
        </span>
        <input
          ref={ref}
          id={id}
          type="file"
          accept={accept}
          aria-label={label}
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            onChange(event.target.files?.[0] ?? null)
            event.target.value = ""
          }}
        />
      </div>
    </div>
  )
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
  const [uploading, setUploading] = useState(false)
  const [uploadScope, setUploadScope] = useState("")
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const components = query.data ?? []
  const scopes = [...new Set(components.map((item) => item.scope))].sort((a, b) => {
    const ai = order.indexOf(a),
      bi = order.indexOf(b)
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b)
  })
  const active = activeScope && scopes.includes(activeScope) ? activeScope : (scopes[0] ?? "")
  const itemsFor = (scope: string) =>
    components.filter((item) => item.scope === scope).sort((a, b) => a.type.localeCompare(b.type))
  const mutate = useMutation({
    mutationFn: ({ scope, file }: { scope: string; file: File }) => api.uploadComponent(scope, file),
    onSuccess: () => client.invalidateQueries({ queryKey: ["components"] }),
  })
  return (
    <div className="ui-root">
      <PageHeader
        title="组件库"
        description="按用途浏览组件，点击查看参数。"
        actions={
          <Button
            onClick={() => {
              setUploadScope(scopes[0] ?? "model")
              setUploading(true)
            }}
          >
            <Plus aria-hidden="true" />
            上传组件
          </Button>
        }
      />
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : !components.length ? (
        <Empty title="暂无可用组件" />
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
                {itemsFor(scope).map((item) => (
                  <button
                    type="button"
                    className="component-item group flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-ring/40 hover:bg-muted/40"
                    key={item.id}
                    onClick={() => setSelected(item)}
                  >
                    <FileCode2
                      className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium">
                      {item.type}
                    </span>
                    {item.origin === "uploaded" && (
                      <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                        本地
                      </Badge>
                    )}
                  </button>
                ))}
              </div>
            </TabsContent>
          ))}
        </Tabs>
      )}
      {selected && <ComponentDetails item={selected} onClose={() => setSelected(null)} />}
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
              value={uploadScope || scopes[0] || "model"}
              onChange={(event) => setUploadScope(event.target.value)}
            >
              {scopes.map((scope) => (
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

function ComponentDetails({ item, onClose }: { item: Component; onClose: () => void }) {
  const queryClient = useQueryClient()
  const schema = useQuery({
    queryKey: ["component-schema", item.scope, item.type],
    queryFn: ({ signal }) => api.componentSchema(item.scope, item.type, signal),
    staleTime: 300_000,
  })
  const checkpoints = useQuery({
    queryKey: ["checkpoints", item.id],
    queryFn: ({ signal }) => api.checkpoints(item.id, signal),
    enabled: item.scope === "model",
  })
  const fileRef = useRef<HTMLInputElement>(null)
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadCheckpoint(item.id, file),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["checkpoints", item.id] }),
  })
  const downloadWeight = useMutation({
    mutationFn: (id: string) => download(`/artifacts/${id}/download`, "model-weight"),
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
  return (
    <Modal title={item.type} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{categories[item.scope] ?? item.scope}</Badge>
        <Badge variant="secondary">{item.origin === "uploaded" ? "本地" : "内置"}</Badge>
      </div>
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
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">参数</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">类型</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">默认值</TableHead>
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
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">模型权重</h3>
            <Button
              variant="outline"
              size="sm"
              disabled={upload.isPending}
              onClick={() => fileRef.current?.click()}
            >
              {upload.isPending ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Upload aria-hidden="true" />
              )}
              上传权重
            </Button>
            <input
              ref={fileRef}
              type="file"
              className="sr-only"
              aria-label="选择模型权重"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) upload.mutate(file)
                event.target.value = ""
              }}
            />
          </div>
          <ErrorNotice error={upload.error ?? checkpoints.error ?? downloadWeight.error} />
          {checkpoints.data?.items.length ? (
            <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
              {checkpoints.data.items.map((weight) => (
                <div className="flex flex-wrap items-center gap-3 px-3 py-2" key={weight.id}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{weight.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {weight.size?.toLocaleString() ?? "—"} bytes
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={downloadWeight.isPending}
                    onClick={() => downloadWeight.mutate(weight.id)}
                  >
                    <Download aria-hidden="true" />
                    下载
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">尚未上传权重。</p>
          )}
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
          <CodeEditor
            ariaLabel="组件登记数据 JSON 只读预览"
            height="420px"
            language="json"
            readOnly
            value={JSON.stringify({ ...item, schema: schema.data ?? item.schema })}
          />
        </CollapsibleContent>
      </Collapsible>
    </Modal>
  )
}
