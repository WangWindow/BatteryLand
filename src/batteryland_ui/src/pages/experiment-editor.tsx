import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  BrainCircuit,
  CheckCircle2,
  FileCode2,
  FileUp,
  Gauge,
  Loader2,
  SlidersHorizontal,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../api/client"
import type { Experiment, Schema, Split, Validation } from "../api/types"
import { CodeEditor } from "../components/code-editor"
import { ErrorNotice, Loading, Modal, PageHeader } from "../components/common"
import { ConfigEditor } from "../components/config-editor"
import { Alert, AlertDescription } from "../components/ui/alert"
import { Badge } from "../components/ui/badge"
import { Button } from "../components/ui/button"
import { Field, FieldDescription, FieldLabel } from "../components/ui/field"
import { Input } from "../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../components/ui/native-select"
import { parseYamlDocument, serializeYaml, setDatasetInDocument } from "../lib/config-document"
import { type DraftShape, initialConfig } from "../lib/initial-config"
import { taskCapability } from "../lib/task-support"
import { cn } from "../lib/utils"
import { currentValidation, type ValidationState, validationFingerprint } from "../lib/validation"

type ImportPreview = {
  name: string
  text: string
}

type ValidationRequest = {
  configText: string
  splitId: string
  version: number
  fingerprint: string
}

type TaskChoice =
  | { kind: "train" }
  | { kind: "finetune" }
  | { kind: "evaluate" }
  | { kind: "import" }
  | { kind: "custom"; taskType: string }

const limitationLabels: Record<string, string> = {
  checkpoint_task_not_supported: "微调/评估任务暂不可提交，可保存草稿；等待权重绑定。",
  custom_split_requires_batterylife_adapter: "当前数据集需要 BatteryLife 自定义数据工厂。",
  empty_training_partition: "训练、验证或测试分组不能为空。",
  source_files_missing_or_unreadable: "数据集中的电池文件缺失或不可读。",
  ambiguous_member_file_names: "数据集存在同名文件，无法确定唯一来源。",
}

const knownTaskTypes = new Set(["batteryliferun", "batterylifefinetune", "batterylifeevaluate"])

function choiceKey(choice: TaskChoice): string {
  return choice.kind === "custom" ? `custom:${choice.taskType}` : choice.kind
}

function choiceShape(choice: TaskChoice): DraftShape {
  if (choice.kind === "finetune") return "finetune"
  if (choice.kind === "evaluate") return "evaluate"
  return "train"
}

function draftText(
  choice: TaskChoice,
  components: Parameters<typeof initialConfig>[0],
  splitName: string,
): string {
  if (choice.kind === "import") return ""
  return initialConfig(components, splitName, {
    shape: choiceShape(choice),
    taskType: choice.kind === "custom" ? choice.taskType : undefined,
  })
}

export default function ExperimentEditorPage() {
  const [params] = useSearchParams()
  const editId = params.get("edit")
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const routeState = location.state as { splitId?: string } | null

  const componentsQuery = useQuery({
    queryKey: ["components"],
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const splitsQuery = useQuery({
    queryKey: ["splits", "select"],
    queryFn: ({ signal }) => api.splits({ page_size: 100 }, signal),
  })
  // Device metadata is loaded once. It is not polled and never blocks the editor.
  const resourcesQuery = useQuery({
    queryKey: ["resources"],
    queryFn: ({ signal }) => api.resources(signal),
    staleTime: 300_000,
  })
  const existingQuery = useQuery({
    queryKey: ["experiment", editId],
    queryFn: ({ signal }) => api.experiment(editId as string, signal),
    enabled: Boolean(editId),
  })

  const [taskChoice, setTaskChoice] = useState<TaskChoice | null>(null)
  const [name, setName] = useState("")
  const [splitId, setSplitId] = useState(routeState?.splitId ?? params.get("split") ?? "")
  const [configText, setConfigText] = useState("")
  const [showYaml, setShowYaml] = useState(false)
  const [validationState, setValidationState] = useState<ValidationState | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<unknown>(null)
  const [changeTaskOpen, setChangeTaskOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const initialized = useRef<string | null>(null)

  const components = componentsQuery.data ?? []
  const runnableSplits = splitsQuery.data?.items.filter((item) => item.execution_ready) ?? []
  const listSplit = splitsQuery.data?.items.find((item) => item.id === splitId)
  const splitFallback = useQuery({
    queryKey: ["split", splitId],
    queryFn: ({ signal }) => api.split(splitId, signal),
    enabled: Boolean(splitId) && !listSplit && !splitsQuery.isPending,
  })
  const selectedSplit: Split | undefined =
    listSplit ?? (splitFallback.data?.id === splitId ? splitFallback.data : undefined)
  const parsedConfig = useMemo(() => parseYamlDocument(configText), [configText])
  const yamlError = configText.trim() ? parsedConfig.error : null
  const splitOptions = useMemo(() => {
    const options = [...runnableSplits]
    if (selectedSplit && !options.some((item) => item.id === selectedSplit.id)) options.push(selectedSplit)
    return options
  }, [runnableSplits, selectedSplit])
  const devices = useMemo(
    () =>
      (resourcesQuery.data ?? []).flatMap(
        (node) => node.resources.gpus?.map((gpu) => `cuda:${gpu.cuda_index}`) ?? [],
      ),
    [resourcesQuery.data],
  )

  useEffect(() => {
    if (!editId || !existingQuery.data) return
    const key = `edit:${editId}`
    if (initialized.current === key) return
    setName(existingQuery.data.name)
    setSplitId(existingQuery.data.split_id ?? "")
    setConfigText(existingQuery.data.config_text)
    initialized.current = key
  }, [editId, existingQuery.data])

  useEffect(() => {
    if (editId || !taskChoice || !selectedSplit) return
    setName((current) => current || `${selectedSplit.name} 实验`)
  }, [editId, selectedSplit, taskChoice])

  useEffect(() => {
    if (editId || !taskChoice || taskChoice.kind === "import" || !selectedSplit) return
    const key = `new:${choiceKey(taskChoice)}:${selectedSplit.id}:${selectedSplit.version}`
    if (initialized.current === key) return
    setConfigText((current) => current || draftText(taskChoice, components, selectedSplit.name))
    initialized.current = key
  }, [components, editId, selectedSplit, taskChoice])

  const fingerprint = validationFingerprint(configText, splitId, selectedSplit?.version ?? 0)
  const fingerprintRef = useRef(fingerprint)
  fingerprintRef.current = fingerprint
  const validation = currentValidation(validationState, fingerprint)

  const validate = useMutation({
    mutationFn: (request: ValidationRequest) =>
      api.validate(request.configText, request.splitId, request.version),
    onSuccess: (result: Validation, request: ValidationRequest) => {
      if (request.fingerprint !== fingerprintRef.current) return
      setValidationState({ validation: result, fingerprint: request.fingerprint })
    },
  })
  const save = useMutation({
    mutationFn: async () => {
      if (!validation || !splitId || !name.trim()) {
        throw new Error("请先完成校验并填写实验名称")
      }
      const body: Schema["ValidatedExperimentWrite"] = {
        name: name.trim(),
        config_text: configText,
        split_text: validation.split_text,
        split_id: splitId,
        split_version: validation.split_version,
        receipt: validation.receipt,
      }
      if (editId && existingQuery.data) {
        return api.updateExperiment(editId, {
          ...body,
          expected_revision: existingQuery.data.revision,
        })
      }
      return api.saveExperiment(body)
    },
    onSuccess: (experiment: Experiment) => {
      client.invalidateQueries({ queryKey: ["experiments"] })
      navigate(`/experiments/${experiment.id}`)
    },
  })

  function updateConfig(text: string) {
    setConfigText(text)
    setValidationState(null)
  }

  function chooseTask(choice: TaskChoice) {
    setTaskChoice(choice)
    setValidationState(null)
    setShowYaml(false)
    setConfigText("")
    setImportPreview(null)
    setImportError(null)
    initialized.current = null
    setChangeTaskOpen(false)
  }

  function confirmChangeTask() {
    setTaskChoice(null)
    setChangeTaskOpen(false)
    setValidationState(null)
    setShowYaml(false)
    setConfigText("")
    setImportPreview(null)
    setImportError(null)
    initialized.current = null
  }

  function changeSplit(id: string) {
    setSplitId(id)
    setValidationState(null)
    const splitToUse =
      splitsQuery.data?.items.find((item) => item.id === id) ??
      (splitFallback.data?.id === id ? splitFallback.data : undefined)
    if (!splitToUse || !configText) return
    const parsed = parseYamlDocument(configText)
    if (parsed.error) return
    const custom = components.find(
      (item) =>
        item.scope === "datafactory" && item.type.toLowerCase() === "batterylandbatterylifedatasetfactory",
    )
    const document = parsed.document.clone()
    setDatasetInDocument(document, splitToUse.name, custom?.type)
    updateConfig(serializeYaml(document))
  }

  async function chooseImport(file: File) {
    setImportError(null)
    try {
      const text = await file.text()
      const parsed = parseYamlDocument(text)
      if (parsed.error) throw parsed.error
      setImportPreview({ name: file.name, text })
    } catch (error) {
      setImportError(error instanceof Error ? error : new Error(String(error)))
    }
  }

  function applyImport() {
    if (!importPreview) return
    updateConfig(importPreview.text)
    setShowYaml(false)
    setImportPreview(null)
  }

  const validationTitle = !validation
    ? ""
    : validation.execution_supported
      ? "配置已通过校验"
      : "配置格式有效，但当前无法运行"
  const validationLimited = Boolean(validation && !validation.execution_supported)
  const validationHint = validation ? "已校验" : validationState ? "配置已变更，请重新校验" : "保存前需要校验"
  const validateBlocked = !name.trim()
    ? "请填写实验名称"
    : !splitId
      ? "请选择数据集"
      : !configText
        ? "请先导入或生成配置"
        : yamlError
          ? "请先修复 YAML"
          : !selectedSplit
            ? "数据集尚未加载"
            : selectedSplit.execution_ready === false
              ? "数据集尚未就绪"
              : undefined
  const saveBlocked = !name.trim()
    ? "请填写实验名称"
    : !validation?.valid
      ? validationState
        ? "配置已变更，请重新校验"
        : "请先校验配置"
      : undefined
  const choices = components
    .filter((item) => item.scope === "task" && !knownTaskTypes.has(item.type.toLowerCase()))
    .sort((left, right) => left.type.localeCompare(right.type))
  const choiceCapability = taskChoice
    ? taskChoice.kind === "import"
      ? { label: "导入 YAML", summary: "从已有配置文件开始，保留 YAML 原文。", note: null }
      : taskCapability(taskTypeOf(taskChoice))
    : null

  return (
    <div className="ui-root">
      <PageHeader
        title={editId ? "编辑实验配置" : "新建实验"}
        description={
          editId
            ? "修改配置并重新校验后保存。"
            : taskChoice
              ? "配置经 DeepPlatform 校验后保存为草稿。"
              : "先选择任务类型，再填写数据集与组件。"
        }
        actions={
          <Button variant="outline" onClick={() => navigate(-1)}>
            <ArrowLeft aria-hidden="true" />
            返回
          </Button>
        }
      />
      <ErrorNotice error={existingQuery.error} />
      {editId && existingQuery.isPending ? (
        <Loading />
      ) : !editId && !taskChoice ? (
        <TaskChooser
          components={choices}
          loading={componentsQuery.isPending}
          error={componentsQuery.error}
          onRetry={() => componentsQuery.refetch()}
          onChoose={chooseTask}
        />
      ) : (
        <div className="flex flex-col gap-6">
          {!editId && taskChoice && choiceCapability && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
              <Badge variant="outline">{choiceCapability.label}</Badge>
              <span className="text-sm text-muted-foreground">{choiceCapability.summary}</span>
              {choiceCapability.note && <span className="text-xs text-warning">{choiceCapability.note}</span>}
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setChangeTaskOpen(true)}>
                更换任务
              </Button>
            </div>
          )}

          <section className="grid gap-4 rounded-lg border border-border p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            <Field>
              <FieldLabel htmlFor="experiment-name">实验名称</FieldLabel>
              <Input
                id="experiment-name"
                aria-label="实验名称"
                aria-required="true"
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：CALCE 模型对比"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="experiment-split">数据集</FieldLabel>
              <NativeSelect
                id="experiment-split"
                aria-label="数据集"
                aria-required="true"
                disabled={splitsQuery.isPending}
                value={splitId}
                onChange={(event) => changeSplit(event.target.value)}
              >
                <NativeSelectOption value="">选择已保存的数据集</NativeSelectOption>
                {splitOptions.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {item.name} · v{item.version} ·{" "}
                    {Object.values(item.counts ?? {})
                      .reduce((sum, value) => sum + value, 0)
                      .toLocaleString()}{" "}
                    个电池
                    {!item.execution_ready ? " · 未就绪" : ""}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>
                {selectedSplit
                  ? `训练 ${selectedSplit.counts.train ?? 0} · 验证 ${selectedSplit.counts.val ?? 0} · 测试 ${
                      selectedSplit.counts.test ?? 0
                    }`
                  : "用于校验和运行的数据集划分。"}
              </FieldDescription>
            </Field>
            {splitsQuery.error && (
              <Alert variant="destructive" className="md:col-span-2">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>数据集列表加载失败。</span>
                  <Button variant="outline" size="sm" onClick={() => splitsQuery.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {splitFallback.error && (
              <Alert variant="destructive" className="md:col-span-2">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>当前数据集读取失败。</span>
                  <Button variant="outline" size="sm" onClick={() => splitFallback.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {selectedSplit && selectedSplit.execution_ready === false && (
              <Alert variant="destructive" className="md:col-span-2">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>该数据集尚未就绪，不能用于新实验。请先修正数据集划分。</AlertDescription>
              </Alert>
            )}
            {!runnableSplits.length && splitsQuery.isSuccess && (
              <Alert className="md:col-span-2">
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>需要先保存一个可运行的数据集。</span>
                  <Button asChild variant="outline" size="sm">
                    <Link to="/data?view=datasets&create=1">前往创建</Link>
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </section>

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">任务配置</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                配置按当前 YAML 结构展示；未展示字段会原样保留。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileRef}
                className="sr-only"
                type="file"
                accept=".yaml,.yml"
                aria-label="导入 YAML 配置"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void chooseImport(file)
                  event.target.value = ""
                }}
              />
              <Button variant="outline" onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden="true" />
                导入 YAML
              </Button>
              <Button
                variant="outline"
                aria-pressed={showYaml}
                disabled={Boolean(yamlError) && !showYaml}
                onClick={() => setShowYaml((value) => !value)}
              >
                <FileCode2 aria-hidden="true" />
                {yamlError && !showYaml ? "修复 YAML" : showYaml ? "属性编辑" : "查看 YAML"}
              </Button>
            </div>
          </div>

          {componentsQuery.error && (
            <Alert>
              <AlertDescription className="flex flex-col gap-2">
                <span>组件目录暂不可用；当前配置仍可查看和编辑。</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => componentsQuery.refetch()}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {importPreview && (
            <Alert>
              <AlertDescription>
                导入 {importPreview.name}？将保留 YAML 原文。
                <span className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={applyImport}>
                    应用
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setImportPreview(null)}>
                    取消
                  </Button>
                </span>
              </AlertDescription>
            </Alert>
          )}
          <ErrorNotice error={importError} />

          {showYaml || yamlError ? (
            <CodeEditor
              ariaLabel="YAML 配置编辑器"
              height="min(65vh, 680px)"
              language="yaml"
              minHeight="470px"
              value={configText}
              onChange={updateConfig}
            />
          ) : configText ? (
            <ConfigEditor
              text={configText}
              components={components}
              devices={devices}
              devicesLoading={resourcesQuery.isPending}
              devicesError={resourcesQuery.error}
              onRefreshDevices={() => resourcesQuery.refetch()}
              onChange={updateConfig}
            />
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center">
              <FileCode2 className="size-6 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">
                {taskChoice?.kind === "import"
                  ? "导入 YAML 文件后开始配置。"
                  : "选择数据集后生成配置；也可以导入 YAML。"}
              </p>
              <Button variant="outline" onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden="true" />
                选择 YAML 文件
              </Button>
            </div>
          )}
          {yamlError && <ErrorNotice error={yamlError} />}
          {validation && (
            <div
              className={cn(
                "rounded-lg border p-4",
                validationLimited ? "border-warning/30 bg-warning/10" : "border-success/30 bg-success/10",
              )}
            >
              <div
                className={cn(
                  "flex items-center gap-2 text-sm font-semibold",
                  validationLimited ? "text-warning" : "text-success",
                )}
              >
                {validationLimited ? (
                  <TriangleAlert className="size-4" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="size-4" aria-hidden="true" />
                )}
                <strong>{validationTitle}</strong>
              </div>
              {validation.limitations.length > 0 ? (
                <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
                  {validation.limitations.map((item) => (
                    <li key={item}>{limitationLabels[item] ?? item.replaceAll("_", " ")}</li>
                  ))}
                </ul>
              ) : (
                validationLimited && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    当前任务或数据集尚不可运行，可保存为草稿。
                  </p>
                )
              )}
            </div>
          )}
          <footer className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs text-muted-foreground">{validationHint}</span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={Boolean(validateBlocked) || validate.isPending || save.isPending}
                title={validateBlocked}
                onClick={() =>
                  validate.mutate({
                    configText,
                    splitId,
                    version: selectedSplit?.version ?? 0,
                    fingerprint,
                  })
                }
              >
                {validate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                校验配置
              </Button>
              <Button
                disabled={Boolean(saveBlocked) || save.isPending}
                title={saveBlocked}
                onClick={() => save.mutate()}
              >
                {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                {editId ? "保存修改" : "保存实验"}
              </Button>
            </div>
          </footer>
          <ErrorNotice error={validate.error ?? save.error} />
        </div>
      )}
      {changeTaskOpen && (
        <Modal
          title="更换任务"
          onClose={() => setChangeTaskOpen(false)}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setChangeTaskOpen(false)}>
                取消
              </Button>
              <Button variant="destructive" onClick={confirmChangeTask}>
                更换任务
              </Button>
            </div>
          }
        >
          <p>更换任务会清空当前配置；已保存的草稿不受影响。</p>
        </Modal>
      )}
    </div>
  )
}

function taskTypeOf(choice: TaskChoice): string {
  if (choice.kind === "finetune") return "batterylifefinetune"
  if (choice.kind === "evaluate") return "batterylifeevaluate"
  if (choice.kind === "custom") return choice.taskType
  if (choice.kind === "import") return ""
  return "batteryliferun"
}

const taskCards = [
  {
    kind: "train" as const,
    title: "训练",
    description: "从零训练 BatteryLife 模型，包含优化器、调度与早停。",
    icon: BrainCircuit,
    badge: null,
  },
  {
    kind: "finetune" as const,
    title: "微调",
    description: "在已有权重上继续训练；权重路径稍后在 YAML 中补充。",
    icon: SlidersHorizontal,
    badge: "可存草稿",
  },
  {
    kind: "evaluate" as const,
    title: "评估",
    description: "加载已有权重，在测试集上评估指标。",
    icon: Gauge,
    badge: "可存草稿",
  },
  {
    kind: "import" as const,
    title: "导入 YAML",
    description: "从已有配置文件开始，保留 YAML 原文。",
    icon: FileUp,
    badge: null,
  },
]

function TaskChooser({
  components,
  loading,
  error,
  onRetry,
  onChoose,
}: {
  components: { id: string; type: string }[]
  loading: boolean
  error: unknown
  onRetry: () => void
  onChoose: (choice: TaskChoice) => void
}) {
  const [customType, setCustomType] = useState("")
  const selectedType =
    customType && components.some((item) => item.type === customType)
      ? customType
      : (components[0]?.type ?? "")
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
        {taskCards.map((card) => {
          const Icon = card.icon
          return (
            <button
              key={card.kind}
              type="button"
              onClick={() => onChoose({ kind: card.kind })}
              className="group flex flex-col gap-2 rounded-lg border border-border p-4 text-left transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <span className="flex items-center gap-2">
                <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground group-hover:text-primary">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="text-base font-semibold">{card.title}</span>
                {card.badge && (
                  <Badge variant="outline" className="ml-auto text-[10px]">
                    {card.badge}
                  </Badge>
                )}
              </span>
              <span className="text-sm text-muted-foreground">{card.description}</span>
            </button>
          )
        })}
      </div>
      <details className="rounded-lg border border-border">
        <summary className="cursor-pointer px-4 py-3 text-base font-semibold">
          其他任务
          <span className="ml-2 text-xs font-normal text-muted-foreground">组件库中注册的任务类型</span>
        </summary>
        <div className="border-t border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">
            微调与评估可保存草稿，提交运行需等待后端接入权重绑定。
          </p>
          {loading ? (
            <p className="mt-3 text-sm text-muted-foreground">正在读取任务类型…</p>
          ) : error ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              组件目录暂不可用。
              <Button variant="outline" size="sm" onClick={onRetry}>
                重试
              </Button>
            </div>
          ) : components.length ? (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Field className="min-w-52 max-w-md flex-1">
                <FieldLabel htmlFor="custom-task-type">任务类型</FieldLabel>
                <NativeSelect
                  id="custom-task-type"
                  aria-label="其他任务类型"
                  value={selectedType}
                  onChange={(event) => setCustomType(event.target.value)}
                >
                  {components.map((item) => (
                    <NativeSelectOption key={item.id} value={item.type}>
                      {taskCapability(item.type).label} · {item.type}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Button
                variant="outline"
                disabled={!selectedType}
                onClick={() => onChoose({ kind: "custom", taskType: selectedType })}
              >
                继续
              </Button>
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">组件库中没有其他任务类型。</p>
          )}
        </div>
      </details>
    </div>
  )
}
