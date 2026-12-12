import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, CircleAlert, Loader2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { api } from "@/api/client"
import type { Battery, Schema, SplitWrite } from "@/api/types"
import { useSelection } from "@/app/context"
import { ErrorNotice } from "@/components/common"
import { PageHeader } from "@/components/layout"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { BatteryExplorer } from "@/features/data-workbench/battery-explorer"
import type { DatasetDescriptionIndex } from "@/lib/dataset-roots"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { countSelection } from "@/lib/selection"
import { cn } from "@/lib/utils"
import { collectLogicalRows, collectRows, collectSplitRows } from "./model"
import { PartitionStep } from "./wizard-partition-step"
import { PreviewStep } from "./wizard-preview-step"

type Partition = "train" | "val" | "test"

export function SplitWizard({
  logicalDatasetId,
  editSplitId,
  fromSelection = false,
  datasetDescriptions,
}: {
  logicalDatasetId?: string
  editSplitId?: string
  fromSelection?: boolean
  datasetDescriptions?: DatasetDescriptionIndex
}) {
  const navigate = useNavigate(),
    client = useQueryClient()
  const { value: selection, setValue: setSelection } = useSelection()
  const sourcesQuery = useQuery({ queryKey: qk.sources(), queryFn: ({ signal }) => api.sources(signal) })
  const logicalDataset = useQuery({
    queryKey: qk.logicalDataset(logicalDatasetId),
    queryFn: ({ signal }) => api.logicalDataset(logicalDatasetId ?? "", signal),
    enabled: Boolean(logicalDatasetId),
  })
  const editSplit = useQuery({
    queryKey: qk.split(editSplitId),
    queryFn: ({ signal }) => api.split(editSplitId ?? "", signal),
    enabled: Boolean(editSplitId),
  })
  const editInitialized = useRef(false)
  const sources = sourcesQuery.data?.items ?? []
  const [step, setStep] = useState(editSplitId || logicalDatasetId ? 1 : 0),
    [name, setName] = useState(""),
    [manual, setManual] = useState(Boolean(editSplitId)),
    [fillRest, setFillRest] = useState(!editSplitId)
  const [train, setTrain] = useState(70),
    [val, setVal] = useState(15),
    [seed, setSeed] = useState(42)
  const [rows, setRows] = useState<Battery[]>([]),
    [assigned, setAssigned] = useState<Record<string, Partition>>({})
  const total = editSplitId
    ? rows.length
    : logicalDatasetId
      ? (logicalDataset.data?.member_count ?? 0)
      : countSelection(selection, sources)
  const selectionInitialized = useRef(false)
  useEffect(() => {
    if (!fromSelection || selectionInitialized.current || !total) return
    selectionInitialized.current = true
    setStep(1)
  }, [fromSelection, total])
  const [marked, setMarked] = useState<string[]>([]),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1)
  const [preview, setPreview] = useState<{
    body: SplitWrite
    counts: Schema["SplitPreviewCounts"]
    execution_ready: boolean
    resolution: Schema["ImportResolution"]
  } | null>(null)
  const expand = useMutation({
    mutationFn: async () => {
      if (editSplitId) return collectSplitRows(editSplitId)
      const items = logicalDatasetId
        ? await collectLogicalRows(logicalDatasetId)
        : await collectRows(selection)
      return { rows: items, assigned: {} as Record<string, Partition> }
    },
    onSuccess: ({ rows: items, assigned: initialAssignments }) => {
      setRows(items)
      setManual(true)
      setAssigned(initialAssignments)
      setMarked([])
    },
  })
  useEffect(() => {
    if (!editSplitId || !editSplit.data || editInitialized.current) return
    editInitialized.current = true
    setName(editSplit.data.name)
    setFillRest(false)
    expand.mutate()
  }, [editSplitId, editSplit.data, expand.mutate])
  const previewMutation = useMutation({
    mutationFn: async () => {
      const partitionsBody = { train: [] as string[], val: [] as string[], test: [] as string[] }
      for (const [id, part] of Object.entries(assigned)) partitionsBody[part].push(id)
      const method =
        manual && !fillRest ? "manual" : manual && Object.keys(assigned).length ? "hybrid" : "random"
      const sourceSelections = editSplitId
        ? [...new Set(rows.map((item) => item.source_id))].map((sourceId) => {
            const source = sources.find((item) => item.id === sourceId)
            if (!source) throw new Error("数据来源已变化，请重新打开划分")
            return {
              source_id: sourceId,
              expected_revision: source.revision,
              include_all: false,
              battery_ids: rows.filter((item) => item.source_id === sourceId).map((item) => item.id),
            }
          })
        : Object.values(selection).map((item) =>
            item.include_all && manual
              ? {
                  ...item,
                  include_all: false,
                  battery_ids: rows
                    .filter((battery) => battery.source_id === item.source_id)
                    .map((battery) => battery.id),
                  excluded_battery_ids: [],
                }
              : item,
          )
      const body: SplitWrite = {
        name: name.trim() || "新数据集",
        source_selections: logicalDatasetId ? [] : sourceSelections,
        ...(logicalDatasetId ? { logical_dataset_id: logicalDatasetId } : {}),
        method,
        ...(method === "manual"
          ? {}
          : { ratios: { train: train / 100, val: val / 100, test: (100 - train - val) / 100 }, seed }),
        partitions: partitionsBody,
      }
      const result = await api.previewSplit(body)
      return {
        body,
        counts: result.counts,
        execution_ready: result.execution_ready,
        resolution: result.resolution,
      }
    },
    onSuccess: (result) => {
      setPreview(result)
      if (!name.trim()) setName("实验数据集")
      setStep(2)
    },
  })
  const save = useMutation({
    mutationFn: () => {
      if (!preview || !name.trim()) throw new Error("请填写名称并预览划分")
      const body = { ...preview.body, name: name.trim() }
      return editSplitId && editSplit.data
        ? api.updateSplit(editSplitId, { ...body, expected_revision: editSplit.data.revision })
        : api.createSplit(body)
    },
    onSuccess: (split) => {
      client.setQueryData(qk.split(split.id), split)
      invalidateQueries(client, qk.splitsPrefix())
      invalidateQueries(client, qk.splitsSummary())
      invalidateQueries(client, qk.sources())
      if (!logicalDatasetId && !editSplitId) setSelection({})
      navigate(`/data?view=datasets&open=${split.id}`)
    },
  })
  function assign(ids: string[], part: Partition | "auto") {
    setAssigned((old) => {
      const next = { ...old }
      for (const id of ids) {
        if (part === "auto") delete next[id]
        else next[id] = part
      }
      return next
    })
  }
  const incompleteManual = manual && !fillRest && Object.keys(assigned).length !== total
  const previewDisabledReason = !total
    ? "请先选择电池"
    : expand.isPending
      ? "正在载入电池成员"
      : incompleteManual
        ? "请为所有电池指定分组"
        : undefined
  const steps = ["选择电池", "设置分组", "预览保存"]
  return (
    <>
      <PageHeader
        back={{ to: "/data?view=datasets", label: "返回数据集" }}
        title={editSplitId ? "编辑数据集" : "新建数据集"}
        description={
          editSplitId
            ? "调整已有数据集的分组并保存为新版本。"
            : "选择电池、设定分组并查看后端计算的实际数量。"
        }
      />
      <nav aria-label="创建划分步骤" className="flex flex-wrap items-center gap-1">
        {steps.map((label, index) => (
          <div className="flex items-center" key={label}>
            {index > 0 && <span className="mx-1 h-px w-4 bg-border sm:w-6" aria-hidden="true" />}
            <button
              type="button"
              aria-current={step === index ? "step" : undefined}
              disabled={index > step || (Boolean(editSplitId) && index === 0)}
              onClick={() => setStep(index)}
              className={cn(
                "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors",
                step === index
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "flex size-5 items-center justify-center rounded-full border text-[11px] tabular-nums",
                  step > index
                    ? "border-primary bg-primary text-primary-foreground"
                    : step === index
                      ? "border-primary text-primary"
                      : "border-border",
                )}
              >
                {step > index ? <Check className="size-3" aria-hidden="true" /> : index + 1}
              </span>
              {label}
            </button>
          </div>
        ))}
      </nav>
      <ErrorNotice
        error={
          sourcesQuery.error ??
          logicalDataset.error ??
          editSplit.error ??
          expand.error ??
          previewMutation.error ??
          save.error
        }
      />
      {logicalDatasetId && logicalDataset.data?.stale && (
        <Alert className="border-destructive/30 bg-destructive/10 [&>svg]:text-destructive">
          <CircleAlert aria-hidden="true" />
          <AlertDescription className="text-destructive">
            逻辑数据集使用的物理数据源已更新。请返回电池视图重新保存逻辑数据集后再创建数据集。
          </AlertDescription>
        </Alert>
      )}
      {step === 0 && !sourcesQuery.isPending && !sources.length && (
        <p className="text-sm text-muted-foreground">先配置数据目录，扫描到电池后即可继续。</p>
      )}
      {step === 0 && (
        <BatteryExplorer
          selection={selection}
          setSelection={setSelection}
          allowLogicalDataset={false}
          createSplitPath={null}
          onContinue={() => setStep(1)}
          datasetDescriptions={datasetDescriptions}
        />
      )}
      {step === 1 && (
        <PartitionStep
          total={total}
          logicalDatasetName={logicalDataset.data?.name}
          manual={manual}
          expandPending={expand.isPending}
          onRatioMode={() => setManual(false)}
          onManualMode={() => expand.mutate()}
          train={train}
          val={val}
          seed={seed}
          onTrainChange={setTrain}
          onValChange={setVal}
          onSeedChange={setSeed}
          fillRest={fillRest}
          onFillRestChange={setFillRest}
          search={search}
          onSearchChange={setSearch}
          page={page}
          onPageChange={setPage}
          rows={rows}
          assigned={assigned}
          onAssign={assign}
          marked={marked}
          onMarkedChange={setMarked}
        />
      )}
      {step === 2 && preview && (
        <PreviewStep
          name={name}
          onNameChange={setName}
          counts={preview.counts}
          executionReady={preview.execution_ready}
        />
      )}
      <footer className="mx-auto mt-8 flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <Button
          variant="outline"
          disabled={step === 0 || Boolean(editSplitId)}
          title={editSplitId ? "编辑已有数据集时不能重新选择电池" : step === 0 ? "已经是第一步" : undefined}
          onClick={() => setStep(step - 1)}
        >
          上一步
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          {step < 2 && (
            <span className="text-xs text-muted-foreground">已选 {total.toLocaleString()} 个</span>
          )}
          {step === 0 ? (
            total === 0 ? (
              <Button disabled title="请先选择电池">
                设置分组
              </Button>
            ) : null
          ) : step === 1 ? (
            <Button
              disabled={!total || expand.isPending || incompleteManual || previewMutation.isPending}
              title={previewDisabledReason}
              onClick={() => previewMutation.mutate()}
            >
              {previewMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              预览划分
            </Button>
          ) : (
            <Button
              disabled={!name.trim() || save.isPending}
              title={name.trim() ? undefined : "请填写数据集名称"}
              onClick={() => save.mutate()}
            >
              {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {editSplitId ? "保存新版本" : "保存数据集"}
            </Button>
          )}
        </div>
      </footer>
    </>
  )
}
