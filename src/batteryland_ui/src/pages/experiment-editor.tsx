import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, CheckCircle2, FileCode2, Loader2, TriangleAlert, Upload, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../api/client"
import type { CheckpointBundle, Component, Experiment, Schema, Split, Validation } from "../api/types"
import { CheckpointPicker } from "../components/checkpoint-picker"
import { CodeEditor } from "../components/code-editor"
import { ErrorNotice, Loading, Modal, PageHeader } from "../components/common"
import { ConfigEditor } from "../components/config-editor"
import { Alert, AlertDescription } from "../components/ui/alert"
import { Badge } from "../components/ui/badge"
import { Button } from "../components/ui/button"
import { Field, FieldDescription, FieldLabel } from "../components/ui/field"
import { Input } from "../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../components/ui/native-select"
import { isCheckpointTask, setModelFromCheckpoint } from "../lib/checkpoints"
import { isRecord, parseYamlDocument, serializeYaml, setDatasetInDocument } from "../lib/config-document"
import { convertConfigShape, type DraftShape, initialConfig } from "../lib/initial-config"
import { componentState, enabledComponents, taskCapability } from "../lib/task-support"
import { cn } from "../lib/utils"
import {
  currentValidation,
  limitationLines,
  type ValidationState,
  validationFingerprint,
} from "../lib/validation"

type ImportPreview = {
  name: string
  text: string
  taskType: string
}

type ValidationRequest = {
  configText: string
  splitId: string
  version: number
  checkpointId: string | null
  fingerprint: string
}

type TaskOption = {
  token: string
  label: string
  type: string
  disabled?: boolean
}

const knownTaskTypes = new Set(["batteryliferun", "batterylifefinetune", "batterylifeevaluate"])

const standardTaskSpecs = [
  { token: "run", label: "训练", type: "BatteryLifeRun" },
  { token: "finetune", label: "微调", type: "BatteryLifeFinetune" },
  { token: "evaluate", label: "评估", type: "BatteryLifeEvaluate" },
]

function shapeForTaskType(type: string): DraftShape {
  const key = type.toLowerCase()
  if (key === "batterylifefinetune") return "finetune"
  if (key === "batterylifeevaluate") return "evaluate"
  return "train"
}

function catalogTaskType(components: Component[], preferred: string): string {
  return (
    components.find((item) => item.scope === "task" && item.type.toLowerCase() === preferred.toLowerCase())
      ?.type ?? preferred
  )
}

function taskTypeFromConfig(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.task)) return ""
  return typeof value.task.type === "string" ? value.task.type.trim() : ""
}

function taskOptions(components: Component[], currentType: string): TaskOption[] {
  const available = enabledComponents(components)
  const unavailableState = (type: string) => {
    const entry = components.find(
      (item) => item.scope === "task" && item.type.toLowerCase() === type.toLowerCase(),
    )
    if (!entry) return null
    const state = componentState(entry)
    return state === "enabled" ? null : state === "disabled" ? "已禁用" : "已删除"
  }
  const standard = standardTaskSpecs.map((spec) => {
    const unavailable = unavailableState(spec.type)
    return {
      token: spec.token,
      label: `${spec.label}${unavailable ? `（${unavailable}）` : ""}`,
      type: catalogTaskType(available, spec.type),
      disabled: Boolean(unavailable),
    }
  })
  const custom = available
    .filter((item) => item.scope === "task" && !knownTaskTypes.has(item.type.toLowerCase()))
    .sort((left, right) => left.type.localeCompare(right.type))
    .map((item) => ({ token: `task:${item.type}`, label: item.type, type: item.type }))
  const options: TaskOption[] = [...standard, ...custom]
  const known = new Set(options.map((option) => option.type.toLowerCase()))
  if (currentType && !known.has(currentType.toLowerCase())) {
    const unavailable = unavailableState(currentType)
    options.push({
      token: `task:${currentType}`,
      label: `${currentType}（当前配置${unavailable ? `，${unavailable}` : ""}）`,
      type: currentType,
      disabled: Boolean(unavailable),
    })
  }
  return options
}

function switchDescription(type: string): string {
  if (shapeForTaskType(type) === "evaluate") {
    return "会保留名称、数据集、种子、设备、模型与数据工厂参数；评估不使用的优化器、调度、损失和早停会被移除。"
  }
  return "会保留名称、数据集、种子、设备、模型与数据工厂参数；任务类型与任务级参数会重置。"
}

export default function ExperimentEditorPage() {
  const [params] = useSearchParams()
  const editId = params.get("edit")
  const navigate = useNavigate()
  const client = useQueryClient()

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

  const entryTask = params.get("task")
  const [taskType, setTaskType] = useState(
    entryTask === "finetune"
      ? "BatteryLifeFinetune"
      : entryTask === "evaluate"
        ? "BatteryLifeEvaluate"
        : "BatteryLifeRun",
  )
  const [name, setName] = useState("")
  const [splitId, setSplitId] = useState(params.get("split") ?? "")
  const [checkpointId, setCheckpointId] = useState(params.get("checkpoint") ?? "")
  const [configText, setConfigText] = useState("")
  const [draftBaseline, setDraftBaseline] = useState("")
  const [showYaml, setShowYaml] = useState(false)
  const [validationState, setValidationState] = useState<ValidationState | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<unknown>(null)
  const [pendingTask, setPendingTask] = useState<TaskOption | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const initialized = useRef<string | null>(null)
  const generatedFor = useRef<string | null>(null)
  const checkpointApplied = useRef<string | null>(null)
  const savedDraft = useRef<Experiment | null>(null)

  const checkpointQuery = useQuery({
    queryKey: ["checkpoint", checkpointId],
    queryFn: ({ signal }) => api.checkpoint(checkpointId, signal),
    enabled: Boolean(checkpointId),
  })
  const checkpoint: CheckpointBundle | undefined =
    checkpointQuery.data?.id === checkpointId ? checkpointQuery.data : undefined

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

  const currentTaskType = taskTypeFromConfig(parsedConfig.value) || taskType
  const options = useMemo(() => taskOptions(components, currentTaskType), [components, currentTaskType])
  const selectedTaskToken =
    options.find((option) => option.type.toLowerCase() === currentTaskType.toLowerCase())?.token ??
    options[0]?.token ??
    ""
  const checkpointRequired = isCheckpointTask(currentTaskType)
  const evaluating = currentTaskType.toLowerCase() === "batterylifeevaluate"
  const boundCheckpointId = checkpointRequired ? checkpointId : ""
  const capability = taskCapability(currentTaskType, {
    registered: components.some(
      (item) => item.scope === "task" && item.type.toLowerCase() === currentTaskType.toLowerCase(),
    ),
    checkpointSelected: Boolean(boundCheckpointId),
  })
  const capabilityClass =
    capability.tone === "success"
      ? "border-success/30 bg-success/10 text-success"
      : capability.tone === "warning"
        ? "border-warning/30 bg-warning/10 text-warning"
        : undefined

  useEffect(() => {
    if (!editId || !existingQuery.data) return
    const key = `edit:${editId}`
    if (initialized.current === key) return
    setName(existingQuery.data.name)
    setSplitId(existingQuery.data.split_id ?? "")
    setCheckpointId(existingQuery.data.checkpoint_id ?? "")
    checkpointApplied.current = existingQuery.data.checkpoint_id ?? null
    setConfigText(existingQuery.data.config_text)
    setDraftBaseline(existingQuery.data.config_text)
    setTaskType(
      taskTypeFromConfig(parseYamlDocument(existingQuery.data.config_text).value) || "BatteryLifeRun",
    )
    initialized.current = key
  }, [editId, existingQuery.data])

  useEffect(() => {
    if (editId || !selectedSplit) return
    setName((current) => current || `${selectedSplit.name} 实验`)
  }, [editId, selectedSplit])

  useEffect(() => {
    if (editId || !selectedSplit || componentsQuery.isPending) return
    if (configText.trim()) return
    const key = `new:${currentTaskType.toLowerCase()}:${selectedSplit.id}:${selectedSplit.version}`
    if (generatedFor.current === key) return
    generatedFor.current = key
    const generated = initialConfig(components, selectedSplit.name, {
      shape: shapeForTaskType(currentTaskType),
      taskType: currentTaskType,
    })
    const text = checkpoint ? setModelFromCheckpoint(generated, checkpoint.model) : generated
    if (checkpoint) checkpointApplied.current = checkpoint.id
    setConfigText(text)
    setDraftBaseline(text)
    setValidationState(null)
  }, [checkpoint, components, componentsQuery.isPending, configText, currentTaskType, editId, selectedSplit])

  // A deep link can load its bundle after the starter config already exists.
  useEffect(() => {
    if (editId || !checkpoint || !configText.trim()) return
    if (checkpointApplied.current === checkpoint.id) return
    if (configText !== draftBaseline) return
    checkpointApplied.current = checkpoint.id
    const next = setModelFromCheckpoint(configText, checkpoint.model)
    if (next === configText) return
    setConfigText(next)
    setDraftBaseline(next)
    setValidationState(null)
  }, [checkpoint, configText, draftBaseline, editId])

  const fingerprint = validationFingerprint(
    configText,
    splitId,
    selectedSplit?.version ?? 0,
    boundCheckpointId,
  )
  const fingerprintRef = useRef(fingerprint)
  fingerprintRef.current = fingerprint
  const validation = currentValidation(validationState, fingerprint)

  const validate = useMutation({
    mutationFn: (request: ValidationRequest) =>
      api.validate(request.configText, request.splitId, request.version, request.checkpointId),
    onSuccess: (result: Validation, request: ValidationRequest) => {
      if (request.fingerprint !== fingerprintRef.current) return
      setValidationState({ validation: result, fingerprint: request.fingerprint })
    },
  })

  function updateConfig(text: string) {
    setConfigText(text)
    setValidationState(null)
  }

  function selectCheckpoint(bundle: CheckpointBundle) {
    const pristine = configText === draftBaseline
    setCheckpointId(bundle.id)
    checkpointApplied.current = bundle.id
    setPickerOpen(false)
    setValidationState(null)
    if (!configText.trim()) return
    const next = setModelFromCheckpoint(configText, bundle.model)
    if (next === configText) return
    setConfigText(next)
    if (pristine) setDraftBaseline(next)
  }

  function clearCheckpoint() {
    setCheckpointId("")
    checkpointApplied.current = null
    setValidationState(null)
  }

  function requestTaskType(token: string) {
    const option = options.find((item) => item.token === token)
    if (!option || option.type.toLowerCase() === currentTaskType.toLowerCase()) return
    if (!configText.trim()) {
      setTaskType(option.type)
      setValidationState(null)
      return
    }
    if (configText !== draftBaseline) {
      setPendingTask(option)
      return
    }
    applyTaskType(option)
  }

  function applyTaskType(option: TaskOption) {
    const text = convertConfigShape(configText, components, selectedSplit?.name, {
      shape: shapeForTaskType(option.type),
      taskType: option.type,
    })
    setTaskType(option.type)
    setConfigText(text)
    setDraftBaseline(text)
    setValidationState(null)
    setPendingTask(null)
  }

  function changeSplit(id: string) {
    const wasPristine = configText === draftBaseline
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
    const next = serializeYaml(document)
    setConfigText(next)
    if (wasPristine) setDraftBaseline(next)
  }

  async function chooseImport(file: File) {
    setImportError(null)
    setImportPreview(null)
    try {
      const text = await file.text()
      const parsed = parseYamlDocument(text)
      if (parsed.error) throw parsed.error
      setImportPreview({ name: file.name, text, taskType: taskTypeFromConfig(parsed.value) })
    } catch (error) {
      setImportError(error instanceof Error ? error : new Error(String(error)))
    }
  }

  function applyImport() {
    if (!importPreview) return
    updateConfig(importPreview.text)
    if (importPreview.taskType) setTaskType(importPreview.taskType)
    setShowYaml(false)
    setImportPreview(null)
  }

  function bodyFor(result: Validation): Schema["ValidatedExperimentWrite"] {
    return {
      name: name.trim(),
      config_text: configText,
      split_text: result.split_text,
      split_id: splitId,
      split_version: result.split_version,
      receipt: result.receipt,
      checkpoint_id: boundCheckpointId || null,
    }
  }

  async function writeDraft(result: Validation): Promise<Experiment> {
    if (!splitId || !name.trim()) throw new Error("请先填写实验名称并选择数据集")
    if (!result.valid) throw new Error("请先通过配置校验")
    const body = bodyFor(result)
    const saved = savedDraft.current
    if (saved) {
      return api.updateExperiment(saved.id, {
        ...body,
        expected_revision: saved.revision,
      })
    }
    if (editId && existingQuery.data) {
      return api.updateExperiment(editId, {
        ...body,
        expected_revision: existingQuery.data.revision,
      })
    }
    return api.saveExperiment(body)
  }

  const save = useMutation({
    mutationFn: async () => {
      if (!validation) throw new Error("请先校验配置")
      const experiment = await writeDraft(validation)
      savedDraft.current = experiment
      return experiment
    },
    onSuccess: (experiment: Experiment) => {
      client.invalidateQueries({ queryKey: ["experiments"] })
      navigate(`/experiments/${experiment.id}`)
    },
  })
  const saveAndSubmit = useMutation({
    mutationFn: async () => {
      if (!validation) throw new Error("请先校验配置")
      if (!validation.valid || !validation.execution_supported) {
        throw new Error("当前配置不能提交运行，可保存为草稿")
      }
      const experiment = await writeDraft(validation)
      savedDraft.current = experiment
      return api.submit(experiment.id)
    },
    onSuccess: (experiment: Experiment) => {
      client.invalidateQueries({ queryKey: ["experiments"] })
      client.setQueryData(["experiment", experiment.id], experiment)
      navigate(`/experiments/${experiment.id}`)
    },
  })

  const validationLimited = Boolean(validation && (!validation.valid || !validation.execution_supported))
  const validationTitle = validation
    ? !validation.valid
      ? "配置未通过校验"
      : validation.execution_supported
        ? "配置已通过校验"
        : "配置有效，暂不可运行"
    : null
  const validationSeen = Boolean(validationState || validate.data)
  const validationLines = validation ? limitationLines(validation) : []
  const validationDetail = validation
    ? !validation.valid
      ? validationLines.length
        ? ""
        : "请修正配置后重新校验。"
      : validation.execution_supported
        ? "可以保存并提交。"
        : validationLines.length
          ? ""
          : "可保存为草稿，等待后端支持后再提交。"
    : validationSeen
      ? "配置已变更，请重新校验。"
      : "保存前需要校验配置。"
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
    : !validation
      ? validationSeen
        ? "配置已变更，请重新校验"
        : "请先校验配置"
      : !validation.valid
        ? "配置未通过校验"
        : undefined
  const submitBlocked = !name.trim()
    ? "请填写实验名称"
    : !validation
      ? validationSeen
        ? "配置已变更，请重新校验"
        : "请先校验配置"
      : !validation.valid
        ? "配置未通过校验"
        : !validation.execution_supported
          ? checkpointRequired && !boundCheckpointId
            ? "请选择源模型（权重）后再提交"
            : "当前任务暂不可提交，可保存草稿"
          : undefined
  const busy = validate.isPending || save.isPending || saveAndSubmit.isPending

  return (
    <div className="ui-root">
      <PageHeader
        title={editId ? "编辑实验配置" : "新建实验"}
        description={
          editId
            ? "修改后重新校验，再保存或提交。"
            : "名称、任务与数据集在同一页完成，微调/评估再绑定源模型。"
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
      ) : editId && existingQuery.isError ? null : (
        <div className="flex flex-col gap-6">
          <section
            aria-label="实验基本信息"
            className={cn(
              "grid gap-4 rounded-lg border border-border bg-muted/20 p-4 sm:grid-cols-2",
              checkpointRequired ? "xl:grid-cols-4" : "xl:grid-cols-3",
            )}
          >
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
              <FieldLabel htmlFor="experiment-task">任务类型</FieldLabel>
              <NativeSelect
                id="experiment-task"
                aria-label="任务类型"
                className="w-full"
                value={selectedTaskToken}
                onChange={(event) => requestTaskType(event.target.value)}
              >
                {options.map((option) => (
                  <NativeSelectOption key={option.token} value={option.token} disabled={option.disabled}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field className="sm:col-span-2 xl:col-span-1">
              <FieldLabel htmlFor="experiment-split">数据集</FieldLabel>
              <NativeSelect
                id="experiment-split"
                aria-label="数据集"
                aria-required="true"
                className="w-full"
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
            {checkpointRequired && (
              <Field className="sm:col-span-2 xl:col-span-1">
                <FieldLabel htmlFor="experiment-checkpoint">源模型</FieldLabel>
                <div className="flex items-center gap-1">
                  <Button
                    id="experiment-checkpoint"
                    type="button"
                    variant="outline"
                    aria-haspopup="dialog"
                    aria-label={checkpoint ? `源模型：${checkpoint.name}，更换` : "选择源模型"}
                    className="h-8 min-w-0 flex-1 justify-start px-2.5 font-normal"
                    onClick={() => setPickerOpen(true)}
                  >
                    <span className={cn("truncate", !checkpoint && "text-muted-foreground")}>
                      {checkpoint
                        ? `${checkpoint.name} · ${checkpoint.model.type ?? checkpoint.component?.type ?? "权重"}`
                        : checkpointId
                          ? checkpointQuery.isError
                            ? "所选权重不可用"
                            : "正在读取所选权重…"
                          : "选择权重"}
                    </span>
                  </Button>
                  {checkpointId && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="清除源模型"
                      onClick={clearCheckpoint}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <FieldDescription>
                  {checkpoint
                    ? evaluating
                      ? "评估只使用所选数据集的测试集。"
                      : "已绑定权重；模型可在下方修改。"
                    : checkpointQuery.isError
                      ? "所选权重已不存在，请重新选择。"
                      : evaluating
                        ? "必选；评估只使用所选数据集的测试集。"
                        : "必选；微调从这份权重开始训练。"}
                </FieldDescription>
              </Field>
            )}
            {splitsQuery.error && (
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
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
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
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
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>该数据集尚未就绪，不能用于新实验。请先修正数据集划分。</AlertDescription>
              </Alert>
            )}
            {!runnableSplits.length && splitsQuery.isSuccess && (
              <Alert className="sm:col-span-2 xl:col-span-full">
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>需要先保存一个可运行的数据集。</span>
                  <Button asChild variant="outline" size="sm">
                    <Link to="/data?view=datasets&create=1">前往创建</Link>
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </section>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-base font-semibold">任务配置</h2>
            <Badge variant="outline" className={capabilityClass}>
              {capability.badge}
            </Badge>
            <p className="min-w-0 text-xs text-muted-foreground">
              {capability.summary}
              {capability.note && ` · ${capability.note}`}
            </p>
            <div className="ml-auto flex flex-wrap gap-2">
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
                导入 {importPreview.name}？将替换当前配置并保留 YAML 原文。
                {importPreview.taskType && `任务类型设为 ${importPreview.taskType}。`}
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
              <p className="text-sm text-muted-foreground">选择数据集后生成配置；也可以导入 YAML。</p>
              <Button variant="outline" onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden="true" />
                选择 YAML 文件
              </Button>
            </div>
          )}
          {yamlError && <ErrorNotice error={yamlError} />}

          <footer className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div
              className={cn(
                "flex min-w-0 items-start flex-wrap gap-2 text-sm",
                validationLimited ? "text-warning" : validation ? "text-success" : "text-muted-foreground",
              )}
              role="status"
              aria-live="polite"
            >
              {validation &&
                (validationLimited ? (
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                ))}
              <div className="flex min-w-0 flex-col gap-1">
                <span className={cn(validation && "font-medium")}>{validationTitle ?? validationDetail}</span>
                {validationTitle && validationLimited && validationLines.length > 0 && (
                  <ul className="flex flex-col gap-0.5 text-xs font-normal text-muted-foreground">
                    {validationLines.map((line) => (
                      <li key={`${line.code}:${line.text}`}>
                        {line.text}
                        {line.componentAction && (
                          <>
                            {" "}
                            <Link to="/components" className="text-primary hover:underline">
                              前往组件库{line.componentAction}
                            </Link>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {validationTitle && (!validationLimited || validationLines.length === 0) && (
                  <span className="text-xs text-muted-foreground">{validationDetail}</span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={Boolean(validateBlocked) || busy}
                title={validateBlocked}
                onClick={() =>
                  validate.mutate({
                    configText,
                    splitId,
                    version: selectedSplit?.version ?? 0,
                    checkpointId: boundCheckpointId || null,
                    fingerprint,
                  })
                }
              >
                {validate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                校验配置
              </Button>
              <Button
                variant="outline"
                disabled={Boolean(saveBlocked) || busy}
                title={saveBlocked}
                onClick={() => save.mutate()}
              >
                {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                保存草稿
              </Button>
              <Button
                disabled={Boolean(submitBlocked) || busy}
                title={submitBlocked}
                onClick={() => saveAndSubmit.mutate()}
              >
                {saveAndSubmit.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                保存并提交
              </Button>
            </div>
          </footer>
          <ErrorNotice error={validate.error ?? save.error ?? saveAndSubmit.error} />
        </div>
      )}
      {pickerOpen && (
        <CheckpointPicker
          selectedId={checkpointId}
          onSelect={selectCheckpoint}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {pendingTask && (
        <Modal
          title="切换任务类型"
          onClose={() => setPendingTask(null)}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setPendingTask(null)}>
                取消
              </Button>
              <Button variant="destructive" onClick={() => applyTaskType(pendingTask)}>
                切换为{pendingTask.label}
              </Button>
            </div>
          }
        >
          <p>当前配置有尚未保存的修改。{switchDescription(pendingTask.type)}</p>
        </Modal>
      )}
    </div>
  )
}
