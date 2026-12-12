import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Download, Loader2, MoreHorizontal, Pencil, Plus, Trash2, Upload } from "lucide-react"
import { useMemo, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { PageHeader, PageShell, Toolbar } from "@/components/layout"
import { SearchField, TotalCount } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { api, download } from "../api/client"
import type { CheckpointBundle, Component, ExperimentSummary } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, Pager, StateTag } from "../components/common"
import { ConfirmDialog } from "../components/confirm-dialog"
import { FileField } from "../components/file-field"
import { QueryState } from "../components/query-state"
import { missingScalerRoles } from "../lib/checkpoints"
import { bytes, date } from "../lib/format"
import { invalidateQueries, qk } from "../lib/query-keys"

const pageSize = 30

function modelName(bundle: CheckpointBundle): string {
  return bundle.model.type ?? bundle.component?.type ?? "—"
}

export default function WeightsPage() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState(1)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<CheckpointBundle | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CheckpointBundle | null>(null)
  const search = params.get("q") ?? ""
  const componentId = params.get("component") ?? ""
  const sourceExperimentId = params.get("source_experiment_id") ?? ""
  const openId = params.get("open") ?? ""
  const query = useQuery({
    queryKey: qk.checkpoints(componentId, sourceExperimentId, search, page),
    queryFn: ({ signal }) =>
      api.checkpoints(
        {
          component_id: componentId || undefined,
          source_experiment_id: sourceExperimentId || undefined,
          q: search || undefined,
          page,
          page_size: pageSize,
        },
        signal,
      ),
    placeholderData: keepPreviousData,
  })
  const componentsQuery = useQuery({
    queryKey: qk.components(),
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const experimentsQuery = useQuery({
    queryKey: qk.experimentSources(),
    queryFn: ({ signal }) => api.experiments({ page_size: 200 }, signal),
    staleTime: 60_000,
  })
  const downloadFile = useMutation({
    mutationFn: async ({ bundle, role }: { bundle: CheckpointBundle; role: string }) => {
      const file = bundle.files.find((item) => item.role === role)
      if (!file) return
      await download(`/checkpoints/${encodeURIComponent(bundle.id)}/files/${role}`, file.name)
    },
  })
  const modelComponents = useMemo(
    () =>
      (componentsQuery.data ?? [])
        .filter((item) => item.scope === "model")
        .sort((left, right) => left.type.localeCompare(right.type)),
    [componentsQuery.data],
  )
  const sourceNames = useMemo(
    () => new Map((experimentsQuery.data?.items ?? []).map((item) => [item.id, item.name])),
    [experimentsQuery.data],
  )
  const rows = query.data?.items ?? []
  const missingScalers = rows.some((bundle) => missingScalerRoles(bundle).length > 0)
  const filtered = Boolean(search || componentId || sourceExperimentId)

  function updateFilter(key: "q" | "component" | "source_experiment_id", value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setPage(1)
    setParams(next, { replace: true })
  }

  return (
    <PageShell>
      <PageHeader
        title="模型权重"
        description="微调、评估和联邦实验使用的权重文件。"
        actions={
          <Button onClick={() => setUploadOpen(true)}>
            <Plus aria-hidden="true" />
            上传权重
          </Button>
        }
      />
      <Toolbar>
        <SearchField
          label="搜索权重"
          placeholder="搜索权重名称…"
          value={search}
          onChange={(value) => updateFilter("q", value)}
        />
        <NativeSelect
          aria-label="模型组件"
          className="w-full sm:w-56"
          value={componentId}
          onChange={(event) => updateFilter("component", event.target.value)}
        >
          <NativeSelectOption value="">全部模型组件</NativeSelectOption>
          {modelComponents.map((item) => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.type}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TotalCount total={query.data?.total} fallback="—" />
      </Toolbar>
      {sourceExperimentId && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          仅显示来源实验：
          <span className="font-medium text-foreground">
            {sourceNames.get(sourceExperimentId) ?? sourceExperimentId}
          </span>
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0"
            onClick={() => updateFilter("source_experiment_id", "")}
          >
            清除
          </Button>
        </p>
      )}
      {missingScalers && (
        <p className="text-xs text-muted-foreground">缺 scaler 的权重可用于微调，不能用于评估。</p>
      )}
      <QueryState
        pending={query.isPending}
        error={query.error ?? componentsQuery.error ?? experimentsQuery.error ?? downloadFile.error}
        empty={
          !rows.length ? (
            <Empty title={filtered ? "没有匹配的权重" : "还没有模型权重"}>
              <p className="text-sm text-muted-foreground">
                {filtered ? "调整搜索或模型组件筛选。" : "上传一份权重后，微调与评估即可绑定它运行。"}
              </p>
              {filtered ? (
                <Button variant="outline" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                  清除筛选
                </Button>
              ) : (
                <Button onClick={() => setUploadOpen(true)}>
                  <Upload aria-hidden="true" />
                  上传权重
                </Button>
              )}
            </Empty>
          ) : undefined
        }
      >
        <div className="overflow-hidden rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>权重</TableHead>
                <TableHead>模型</TableHead>
                <TableHead>来源</TableHead>
                <TableHead numeric>大小</TableHead>
                <TableHead className="hidden xl:table-cell">创建时间</TableHead>
                <TableHead numeric>使用</TableHead>
                <TableHead className="w-[210px]">
                  <span className="sr-only">操作</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((bundle) => {
                const sourceName = bundle.source_experiment_id
                  ? sourceNames.get(bundle.source_experiment_id)
                  : undefined
                const used = bundle.experiments.length
                const missing = missingScalerRoles(bundle)
                const evaluateReason = missing.length
                  ? `评估需要 label_scaler 和 life_class_scaler；此权重缺少：${missing.join("、")}。`
                  : undefined
                return (
                  <TableRow key={bundle.id}>
                    <TableCell className="max-w-[240px]">
                      <span className="block truncate font-medium">{bundle.name}</span>
                      {bundle.description && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {bundle.description}
                        </span>
                      )}
                      {missing.length > 0 && (
                        <span className="mt-0.5 block text-[11px] leading-tight text-warning">
                          评估缺少：{missing.join("、")}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{modelName(bundle)}</TableCell>
                    <TableCell>
                      {bundle.source_experiment_id ? (
                        <Link
                          to={`/experiments/${bundle.source_experiment_id}`}
                          className="text-primary hover:underline"
                        >
                          {sourceName ?? "查看来源实验"}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">上传</span>
                      )}
                    </TableCell>
                    <TableCell numeric>
                      <span className="block tabular-nums">{bytes(bundle.size)}</span>
                      <span className="text-xs text-muted-foreground">{bundle.files.length} 个文件</span>
                    </TableCell>
                    <TableCell className="hidden xl:table-cell">{date(bundle.created_at)}</TableCell>
                    <TableCell numeric>
                      <span
                        title={used ? bundle.experiments.map((item) => item.name).join("、") : "没有实验引用"}
                      >
                        {used ? `${used} 个实验` : "—"}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-nowrap items-center justify-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            navigate(
                              `/experiments/new?task=finetune&checkpoint=${encodeURIComponent(bundle.id)}`,
                            )
                          }
                        >
                          新建微调
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={Boolean(evaluateReason)}
                          title={evaluateReason}
                          onClick={() =>
                            navigate(
                              `/experiments/new?task=evaluate&checkpoint=${encodeURIComponent(bundle.id)}`,
                            )
                          }
                        >
                          新建评估
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={`权重操作：${bundle.name}`}>
                              <MoreHorizontal aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem
                              disabled={downloadFile.isPending}
                              onSelect={() => downloadFile.mutate({ bundle, role: "weights" })}
                            >
                              <Download aria-hidden="true" />
                              下载权重
                            </DropdownMenuItem>
                            {bundle.files.some((item) => item.role === "label_scaler") && (
                              <DropdownMenuItem
                                disabled={downloadFile.isPending}
                                onSelect={() => downloadFile.mutate({ bundle, role: "label_scaler" })}
                              >
                                <Download aria-hidden="true" />
                                下载 label_scaler
                              </DropdownMenuItem>
                            )}
                            {bundle.files.some((item) => item.role === "life_class_scaler") && (
                              <DropdownMenuItem
                                disabled={downloadFile.isPending}
                                onSelect={() => downloadFile.mutate({ bundle, role: "life_class_scaler" })}
                              >
                                <Download aria-hidden="true" />
                                下载 life_class_scaler
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setEditTarget(bundle)}>
                              <Pencil aria-hidden="true" />
                              编辑信息
                            </DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(bundle)}>
                              <Trash2 aria-hidden="true" />
                              删除权重
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        <Pager page={page} size={pageSize} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
      {uploadOpen && (
        <UploadDialog
          components={modelComponents}
          componentsError={componentsQuery.error}
          experiments={experimentsQuery.data?.items ?? []}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            void invalidateQueries(client, qk.checkpointsPrefix())
            setUploadOpen(false)
          }}
        />
      )}
      {editTarget && (
        <EditDialog
          bundle={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            void invalidateQueries(client, qk.checkpointsPrefix())
            void invalidateQueries(client, qk.checkpoint(editTarget.id))
            setEditTarget(null)
          }}
        />
      )}
      {deleteTarget && (
        <DeleteDialog
          bundle={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            if (query.data && query.data.items.length === 1 && page > 1) setPage((current) => current - 1)
            void invalidateQueries(client, qk.checkpointsPrefix())
            setDeleteTarget(null)
          }}
        />
      )}
      {openId && (
        <WeightDetails
          id={openId}
          onClose={() => {
            const next = new URLSearchParams(params)
            next.delete("open")
            setParams(next, { replace: true })
          }}
        />
      )}
    </PageShell>
  )
}

function WeightDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const query = useQuery({
    queryKey: qk.checkpoint(id),
    queryFn: ({ signal }) => api.checkpoint(id, signal),
  })
  return (
    <Modal title="权重详情" onClose={onClose} footer={<Button onClick={onClose}>关闭</Button>}>
      {query.isPending ? (
        <Loading label="正在读取权重" />
      ) : query.error ? (
        <ErrorNotice error={query.error} />
      ) : query.data ? (
        <>
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium">{query.data.name}</p>
            {query.data.description && (
              <p className="text-sm text-muted-foreground">{query.data.description}</p>
            )}
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">模型</dt>
              <dd className="mt-0.5 text-[13px]">{modelName(query.data)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">来源</dt>
              <dd className="mt-0.5 text-[13px]">
                {query.data.source_experiment_id ? (
                  <Link
                    to={`/experiments/${query.data.source_experiment_id}`}
                    className="text-primary hover:underline"
                  >
                    来源实验
                  </Link>
                ) : (
                  "上传"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">创建时间</dt>
              <dd className="mt-0.5 text-[13px]">{date(query.data.created_at)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">大小</dt>
              <dd className="mt-0.5 text-[13px] tabular-nums">
                {bytes(query.data.size)} · {query.data.files.length} 个文件
              </dd>
            </div>
          </dl>
          <div className="overflow-hidden rounded-lg border border-border">
            <ul className="divide-y divide-border">
              {query.data.files.map((file) => (
                <li key={file.role} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
                  <code className="min-w-0 flex-1 font-mono text-xs break-all">{file.name}</code>
                  <span className="text-xs text-muted-foreground">{file.role}</span>
                </li>
              ))}
            </ul>
          </div>
          {query.data.experiments.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold">引用的实验</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {query.data.experiments.map((item) => (
                  <li key={item.id}>
                    <Link to={`/experiments/${item.id}`} className="text-primary hover:underline">
                      {item.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : null}
    </Modal>
  )
}

function UploadDialog({
  components,
  componentsError,
  experiments,
  onClose,
  onUploaded,
}: {
  components: Component[]
  componentsError: unknown
  experiments: ExperimentSummary[]
  onClose: () => void
  onUploaded: () => void
}) {
  const [componentId, setComponentId] = useState("")
  const [weights, setWeights] = useState<File | null>(null)
  const [labelScaler, setLabelScaler] = useState<File | null>(null)
  const [lifeClassScaler, setLifeClassScaler] = useState<File | null>(null)
  const [sourceExperimentId, setSourceExperimentId] = useState("")
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const upload = useMutation({
    mutationFn: () =>
      api.uploadCheckpoint({
        componentId,
        file: weights as File,
        name,
        description,
        labelScaler,
        lifeClassScaler,
        sourceExperimentId,
      }),
    onSuccess: onUploaded,
  })
  const completed = experiments
    .filter((item) => item.state === "succeeded")
    .sort((left, right) => right.created_at.localeCompare(left.created_at))
  const blocked = !componentId ? "请选择模型组件" : !weights ? "请选择权重文件" : undefined

  return (
    <Modal
      title="上传权重"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" disabled={upload.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={Boolean(blocked) || upload.isPending}
            title={blocked}
            onClick={() => upload.mutate()}
          >
            {upload.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            上传权重
          </Button>
        </>
      }
    >
      <ErrorNotice error={upload.error ?? componentsError} />
      {!components.length ? (
        <p className="text-sm text-muted-foreground">组件库中还没有可用的模型组件，暂时无法上传权重。</p>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="weight-component">模型组件</FieldLabel>
            <NativeSelect
              id="weight-component"
              aria-required="true"
              value={componentId}
              onChange={(event) => setComponentId(event.target.value)}
            >
              <NativeSelectOption value="">选择模型组件</NativeSelectOption>
              {components.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.type}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <FileField
            id="weight-file"
            label="权重文件"
            accept=".safetensors,.pth,.pt"
            file={weights}
            onChange={setWeights}
            description="支持 .safetensors、.pth 或 .pt 文件。"
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FileField
              id="weight-label-scaler"
              label="label_scaler（可选）"
              accept=""
              file={labelScaler}
              onChange={setLabelScaler}
            />
            <FileField
              id="weight-life-class-scaler"
              label="life_class_scaler（可选）"
              accept=""
              file={lifeClassScaler}
              onChange={setLifeClassScaler}
            />
          </div>
          <Field>
            <FieldLabel htmlFor="weight-source-experiment">从实验复制 scaler（可选）</FieldLabel>
            <NativeSelect
              id="weight-source-experiment"
              value={sourceExperimentId}
              onChange={(event) => setSourceExperimentId(event.target.value)}
            >
              <NativeSelectOption value="">不复制</NativeSelectOption>
              {completed.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>从已完成实验的产物复制缺少的 scaler 文件。</FieldDescription>
          </Field>
          <p className="text-xs text-muted-foreground">
            微调只需要权重；评估还需要 label_scaler 和 life_class_scaler。可从源实验复制。
          </p>
          <Field>
            <FieldLabel htmlFor="weight-name">名称（可选）</FieldLabel>
            <Input
              id="weight-name"
              maxLength={200}
              placeholder="默认使用模型类型 + checkpoint"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="weight-description">说明（可选）</FieldLabel>
            <Textarea
              id="weight-description"
              rows={2}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
        </>
      )}
    </Modal>
  )
}

function EditDialog({
  bundle,
  onClose,
  onSaved,
}: {
  bundle: CheckpointBundle
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(bundle.name)
  const [description, setDescription] = useState(bundle.description)
  const update = useMutation({
    mutationFn: () =>
      api.updateCheckpoint(bundle.id, {
        name: name.trim(),
        description,
      }),
    onSuccess: onSaved,
  })
  return (
    <Modal
      title="编辑权重信息"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" disabled={update.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={!name.trim() || update.isPending}
            title={!name.trim() ? "请填写名称" : undefined}
            onClick={() => update.mutate()}
          >
            {update.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            保存
          </Button>
        </>
      }
    >
      <ErrorNotice error={update.error} />
      <Field>
        <FieldLabel htmlFor="weight-edit-name">名称</FieldLabel>
        <Input
          id="weight-edit-name"
          aria-required="true"
          maxLength={200}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="weight-edit-description">说明</FieldLabel>
        <Textarea
          id="weight-edit-description"
          rows={3}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
    </Modal>
  )
}

function DeleteDialog({
  bundle,
  onClose,
  onDeleted,
}: {
  bundle: CheckpointBundle
  onClose: () => void
  onDeleted: () => void
}) {
  const remove = useMutation({
    mutationFn: () => api.deleteCheckpoint(bundle.id),
    onSuccess: onDeleted,
  })
  return (
    <ConfirmDialog
      title="删除权重"
      description={
        <>
          <p>确定删除“{bundle.name}”吗？权重文件和登记信息会移除，此操作无法撤销。</p>
          {bundle.experiments.length ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm">
                {bundle.experiments.length}{" "}
                个实验引用此权重。排队或运行中的实验会阻止删除；其他状态只保留引用。
              </p>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {bundle.experiments.map((item) => (
                  <li key={item.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-sm">{item.name}</span>
                    <StateTag state={item.state} />
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">没有实验引用它。</p>
          )}
        </>
      }
      confirmLabel="删除权重"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
    />
  )
}
