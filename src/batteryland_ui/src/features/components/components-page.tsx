import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FileCode2, Plus } from "lucide-react"
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { api } from "@/api/client"
import type { Component } from "@/api/types"
import { Empty } from "@/components/common"
import { PageHeader, PageShell, Toolbar } from "@/components/layout"
import { SearchField } from "@/components/list-toolbar"
import { QueryState } from "@/components/query-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { categories } from "@/lib/format"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { componentState } from "@/lib/task-support"
import { cn } from "@/lib/utils"
import { ComponentDetails } from "./component-details"
import { orderScopes, originLabel } from "./model"
import { StateBadge } from "./state-badge"
import { ComponentUploadDialog } from "./upload-dialog"

export default function ComponentsPage() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: qk.components(),
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const [params, setParams] = useSearchParams()
  const openId = params.get("open") ?? ""
  const [selected, setSelected] = useState<Component | null>(null)
  const [activeScope, setActiveScope] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [showDeleted, setShowDeleted] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadScope, setUploadScope] = useState("")
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const components = query.data ?? []
  const allScopes = orderScopes([...new Set(components.map((item) => item.scope))])
  useEffect(() => {
    if (!openId || !components.length) return
    const target = components.find((item) => item.id === openId)
    if (target) setSelected(target)
  }, [components, openId])
  function openUpload() {
    setUploadScope(allScopes[0] ?? "model")
    setUploading(true)
  }
  function closeDetails() {
    setSelected(null)
    if (!openId) return
    const next = new URLSearchParams(params)
    next.delete("open")
    setParams(next, { replace: true })
  }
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
    onSuccess: () => invalidateQueries(client, qk.components()),
  })
  return (
    <PageShell>
      <PageHeader
        title="组件库"
        description="按用途浏览训练组件；可禁用、恢复或上传自定义组件。"
        actions={
          <Button onClick={openUpload}>
            <Plus aria-hidden="true" />
            上传组件
          </Button>
        }
      />
      <Toolbar>
        <SearchField label="搜索组件" placeholder="搜索组件名称…" value={search} onChange={setSearch} />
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
      </Toolbar>
      <QueryState
        pending={query.isPending}
        error={query.error}
        empty={
          !components.length ? (
            <Empty title="还没有组件">
              <p className="text-sm text-muted-foreground">上传 Python 组件后，实验配置即可选择它。</p>
              <Button onClick={openUpload}>
                <Plus aria-hidden="true" />
                上传组件
              </Button>
            </Empty>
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
          ) : undefined
        }
      >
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
      </QueryState>
      {selected && (
        <ComponentDetails item={selected} onClose={closeDetails} onChanged={(next) => setSelected(next)} />
      )}
      {uploading && (
        <ComponentUploadDialog
          allScopes={allScopes}
          scope={uploadScope}
          onScopeChange={setUploadScope}
          file={uploadFile}
          onFileChange={setUploadFile}
          pending={mutate.isPending}
          error={mutate.error}
          onClose={() => setUploading(false)}
          onUpload={() => {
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
        />
      )}
    </PageShell>
  )
}
