import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, CheckCircle2, FileCode2, Loader2, TriangleAlert, Upload, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../api/client"
import type {
  CheckpointBundle,
  Experiment,
  FederatedSplit,
  Schema,
  Split,
  TrainingTask,
  Validation,
} from "../api/types"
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
import { setModelFromCheckpoint } from "../lib/checkpoints"
import {
  isRecord,
  normalizeConfigText,
  parseYamlDocument,
  serializeYaml,
  setDatasetInDocument,
} from "../lib/config-document"
import {
  applyFederatedTask,
  defaultFederatedForm,
  federatedFormFromConfig,
  federatedStrategies,
  federatedTask,
  federatedTaskParams,
  fieldDescription,
  strategyDescription,
  strategyFields,
  strategyLabel,
} from "../lib/federated"
import {
  applyFineTuneVariant,
  type FineTuneVariant,
  fineTuneVariant,
  fineTuneVariantOptions,
} from "../lib/fine-tune"
import { convertConfigShape, initialConfig } from "../lib/initial-config"
import {
  type TaskOption,
  taskCapability,
  taskEvaluationOnly,
  taskOptions,
  taskRegistered,
  taskRequiresCheckpoint,
  taskShape,
} from "../lib/task-support"
import { cn } from "../lib/utils"
import {
  currentValidation,
  limitationLines,
  limitationTargets,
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
  federatedSplitId: string | null
  checkpointId: string | null
  fingerprint: string
}

function taskTypeFromConfig(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.task)) return ""
  return typeof value.task.type === "string" ? value.task.type.trim() : ""
}

function switchDescription(type: string, tasks?: TrainingTask[]): string {
  if (taskShape(type, tasks) === "evaluate") {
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
  const tasksQuery = useQuery({
    queryKey: ["training", "tasks"],
    queryFn: ({ signal }) => api.tasks(signal),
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
        : entryTask === "federated"
          ? "BatteryLifeFederated"
          : "BatteryLifeRun",
  )
  const [name, setName] = useState("")
  const nameBaseline = useRef("")
  const [splitId, setSplitId] = useState(params.get("split") ?? "")
  const [federatedSplitId, setFederatedSplitId] = useState(params.get("federated_split") ?? "")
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

  // Federated splits are only listed when the provider declares the task, so an
  // ordinary editor never asks for them.
  const hasFederatedTask = Boolean(tasksQuery.data?.some((task) => task.kind === "federated"))
  const federatedQuery = useQuery({
    queryKey: ["federated-splits", "select"],
    queryFn: ({ signal }) => api.federatedSplits({ page_size: 100 }, signal),
    enabled: hasFederatedTask,
  })
  const federatedFallback = useQuery({
    queryKey: ["federated-split", federatedSplitId],
    queryFn: ({ signal }) => api.federatedSplit(federatedSplitId, signal),
    enabled:
      hasFederatedTask &&
      Boolean(federatedSplitId) &&
      !federatedQuery.data?.items.some((item) => item.id === federatedSplitId),
  })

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

  const tasks = tasksQuery.data
  const currentTaskType = taskTypeFromConfig(parsedConfig.value) || taskType
  const draftShape = taskShape(currentTaskType, tasks)
  const federatedDescriptor = federatedTask(tasks)
  const federated = draftShape === "federated"
  const federatedItems = federatedQuery.data?.items ?? []
  const listFederatedSplit = federatedItems.find((item) => item.id === federatedSplitId)
  const selectedFederatedSplit: FederatedSplit | undefined =
    listFederatedSplit ??
    (federatedFallback.data?.id === federatedSplitId ? federatedFallback.data : undefined)
  const federatedOptions = useMemo(() => {
    const items = [...federatedItems]
    if (selectedFederatedSplit && !items.some((item) => item.id === selectedFederatedSplit.id)) {
      items.push(selectedFederatedSplit)
    }
    return items
  }, [federatedItems, selectedFederatedSplit])
  const federatedForm = useMemo(
    () => federatedFormFromConfig(parsedConfig.value, federatedDescriptor),
    [parsedConfig.value, federatedDescriptor],
  )
  const strategies = federatedStrategies(federatedDescriptor)
  const selectedStrategy = strategies.find(
    (item) => item.name.toLowerCase() === federatedForm.strategy.toLowerCase(),
  )
  const parameterFields = strategyFields(selectedStrategy)
  const positiveInteger = (text: string) => /^\d+$/.test(text.trim()) && Number(text) > 0
  const roundsInvalid = federatedForm.rounds.trim() !== "" && !positiveInteger(federatedForm.rounds)
  const localEpochsInvalid =
    federatedForm.localEpochs.trim() !== "" && !positiveInteger(federatedForm.localEpochs)
  const datasetName = federated ? (selectedFederatedSplit?.dataset ?? "") : (selectedSplit?.name ?? "")
  const options = useMemo(() => taskOptions(tasks, currentTaskType), [tasks, currentTaskType])
  const selectedTaskToken =
    options.find((option) => option.type.toLowerCase() === currentTaskType.toLowerCase())?.token ??
    options[0]?.token ??
    ""
  const checkpointRequired = taskRequiresCheckpoint(currentTaskType, tasks)
  const evaluating = taskEvaluationOnly(currentTaskType, tasks)
  const fineTuning = currentTaskType.toLowerCase() === "batterylifefinetune"
  const variant = useMemo(() => fineTuneVariant(parsedConfig.value), [parsedConfig.value])
  const boundCheckpointId = checkpointRequired || federated ? checkpointId : ""
  const capability = taskCapability(currentTaskType, {
    registered: taskRegistered(currentTaskType, tasks),
    requiresCheckpoint: checkpointRequired,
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
    nameBaseline.current = existingQuery.data.name
    setSplitId(existingQuery.data.split_id ?? "")
    setCheckpointId(existingQuery.data.checkpoint_id ?? "")
    checkpointApplied.current = existingQuery.data.checkpoint_id ?? null
    // Drafts saved before the BatteryLand adapter was retired are shown and
    // saved with DeepPlatform's own factory name.
    const loaded = normalizeConfigText(existingQuery.data.config_text)
    setConfigText(loaded)
    setDraftBaseline(loaded)
    setTaskType(taskTypeFromConfig(parseYamlDocument(loaded).value) || "BatteryLifeRun")
    initialized.current = key
  }, [editId, existingQuery.data])

  useEffect(() => {
    if (editId) return
    const source = federated ? selectedFederatedSplit?.name : selectedSplit?.name
    if (!source) return
    setName((current) => {
      if (current) return current
      const suggested = `${source} 实验`
      nameBaseline.current = suggested
      return suggested
    })
  }, [editId, federated, selectedFederatedSplit, selectedSplit])

  useEffect(() => {
    if (editId || !datasetName || componentsQuery.isPending) return
    if (configText.trim()) return
    const key = federated
      ? `new:${currentTaskType.toLowerCase()}:${draftShape}:federated:${federatedSplitId}`
      : `new:${currentTaskType.toLowerCase()}:${draftShape}:${selectedSplit?.id}:${selectedSplit?.version}`
    if (generatedFor.current === key) return
    generatedFor.current = key
    const generated = initialConfig(components, datasetName, {
      shape: draftShape,
      taskType: currentTaskType,
      taskParams: federated
        ? federatedTaskParams(defaultFederatedForm(federatedDescriptor), federatedDescriptor)
        : undefined,
    })
    const draft = federated
      ? applyFederatedTask(
          generated,
          defaultFederatedForm(federatedDescriptor),
          currentTaskType,
          federatedDescriptor,
        )
      : generated
    const text = checkpoint ? setModelFromCheckpoint(draft, checkpoint.model) : draft
    if (checkpoint) checkpointApplied.current = checkpoint.id
    setConfigText(text)
    setDraftBaseline(text)
  }, [
    checkpoint,
    components,
    componentsQuery.isPending,
    configText,
    currentTaskType,
    datasetName,
    draftShape,
    editId,
    federated,
    federatedDescriptor,
    federatedSplitId,
    selectedSplit,
  ])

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
  }, [checkpoint, configText, draftBaseline, editId])

  const splitReference = federated
    ? `federated:${federatedSplitId}`
    : `split:${splitId}:${selectedSplit?.version ?? 0}`
  const fingerprint = validationFingerprint(configText, splitReference, boundCheckpointId)
  const fingerprintRef = useRef(fingerprint)
  fingerprintRef.current = fingerprint
  const validation = currentValidation(validationState, fingerprint)
  // The last result stays visible (dimmed) after an edit until auto-validation replaces it.
  const staleValidation =
    validationState && validationState.fingerprint !== fingerprint ? validationState.validation : null

  const validateBlocked = !name.trim()
    ? "请填写实验名称"
    : federated
      ? !federatedSplitId
        ? "请选择联邦划分"
        : !configText
          ? "请先导入或生成配置"
          : yamlError
            ? "请先修复 YAML"
            : undefined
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

  const validate = useMutation({
    mutationFn: (request: ValidationRequest) =>
      request.federatedSplitId
        ? api.validateFederated(request.configText, request.federatedSplitId, request.checkpointId)
        : api.validate(request.configText, request.splitId, request.version, request.checkpointId),
    onSuccess: (result: Validation, request: ValidationRequest) => {
      if (request.fingerprint !== fingerprintRef.current) return
      setValidationState({ validation: result, fingerprint: request.fingerprint })
    },
  })

  function updateConfig(text: string) {
    setConfigText(text)
  }

  function selectCheckpoint(bundle: CheckpointBundle) {
    const pristine = configText === draftBaseline
    setCheckpointId(bundle.id)
    checkpointApplied.current = bundle.id
    setPickerOpen(false)
    if (!configText.trim()) return
    const next = setModelFromCheckpoint(configText, bundle.model)
    if (next === configText) return
    setConfigText(next)
    if (pristine) setDraftBaseline(next)
  }

  function clearCheckpoint() {
    setCheckpointId("")
    checkpointApplied.current = null
  }

  function requestTaskType(token: string) {
    const option = options.find((item) => item.token === token)
    if (!option || option.type.toLowerCase() === currentTaskType.toLowerCase()) return
    if (!configText.trim()) {
      setTaskType(option.type)
      return
    }
    if (configText !== draftBaseline) {
      setPendingTask(option)
      return
    }
    applyTaskType(option)
  }

  function applyTaskType(option: TaskOption) {
    const shape = taskShape(option.type, tasks)
    const target = shape === "federated" ? federatedTask(tasks) : undefined
    const text = convertConfigShape(configText, components, datasetName, {
      shape,
      taskType: option.type,
      taskParams:
        shape === "federated" ? federatedTaskParams(defaultFederatedForm(target), target) : undefined,
    })
    setTaskType(option.type)
    setConfigText(text)
    setDraftBaseline(text)
    setPendingTask(null)
  }

  function changeFineTuneMode(next: FineTuneVariant) {
    const text = applyFineTuneVariant(configText, next, components)
    if (text === configText) return
    const pristine = configText === draftBaseline
    setConfigText(text)
    if (pristine) setDraftBaseline(text)
  }

  function updateFederated(next: Partial<typeof federatedForm>) {
    const text = applyFederatedTask(
      configText,
      { ...federatedForm, ...next },
      currentTaskType,
      federatedDescriptor,
    )
    if (text === configText) return
    const pristine = configText === draftBaseline
    setConfigText(text)
    if (pristine) setDraftBaseline(text)
  }

  function changeFederatedSplit(id: string) {
    const wasPristine = configText === draftBaseline
    setFederatedSplitId(id)
    const splitToUse =
      federatedItems.find((item) => item.id === id) ??
      (federatedFallback.data?.id === id ? federatedFallback.data : undefined)
    if (!splitToUse || !configText) return
    const parsed = parseYamlDocument(configText)
    if (parsed.error) return
    const document = parsed.document.clone()
    setDatasetInDocument(document, splitToUse.dataset)
    const next = serializeYaml(document)
    setConfigText(next)
    if (wasPristine) setDraftBaseline(next)
  }

  function changeSplit(id: string) {
    const wasPristine = configText === draftBaseline
    setSplitId(id)
    const splitToUse =
      splitsQuery.data?.items.find((item) => item.id === id) ??
      (splitFallback.data?.id === id ? splitFallback.data : undefined)
    if (!splitToUse || !configText) return
    const parsed = parseYamlDocument(configText)
    if (parsed.error) return
    const document = parsed.document.clone()
    setDatasetInDocument(document, splitToUse.name)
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
    const base = {
      name: name.trim(),
      config_text: configText,
      split_text: result.split_text,
      receipt: result.receipt,
      checkpoint_id: boundCheckpointId || null,
    }
    return federated
      ? { ...base, federated_split_id: federatedSplitId }
      : { ...base, split_id: splitId, split_version: result.split_version }
  }

  async function writeDraft(result: Validation): Promise<Experiment> {
    const reference = federated ? federatedSplitId : splitId
    if (!reference || !name.trim()) {
      throw new Error(federated ? "请先填写实验名称并选择联邦划分" : "请先填写实验名称并选择数据集")
    }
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
      allowLeave.current = true
      client.invalidateQueries({ queryKey: ["experiments"] })
      navigate(`/experiments/${experiment.id}`)
    },
  })

  // Validation runs by itself once the bindings are complete; the button stays
  // for an explicit re-check after a failed attempt.
  const autoRequested = useRef("")
  const autoValidateReady =
    !validateBlocked &&
    Boolean(configText.trim()) &&
    !validate.isPending &&
    validationState?.fingerprint !== fingerprint
  useEffect(() => {
    if (!autoValidateReady) return
    if (autoRequested.current === fingerprint) return
    const timer = window.setTimeout(() => {
      // Recorded when fired, not when scheduled: StrictMode runs this effect
      // twice per render and the first timer is cleaned up.
      autoRequested.current = fingerprint
      validate.mutate({
        configText,
        splitId,
        version: selectedSplit?.version ?? 0,
        federatedSplitId: federated ? federatedSplitId : null,
        checkpointId: boundCheckpointId || null,
        fingerprint,
      })
    }, 600)
    return () => window.clearTimeout(timer)
  }, [
    autoValidateReady,
    boundCheckpointId,
    configText,
    federated,
    federatedSplitId,
    fingerprint,
    selectedSplit,
    splitId,
    validate,
  ])

  // Leaving with unsaved edits asks first; saving releases the guard itself.
  const dirty = configText !== draftBaseline || name !== nameBaseline.current
  const allowLeave = useRef(false)
  const [guardOpen, setGuardOpen] = useState(false)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      !allowLeave.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  )
  useEffect(() => {
    if (blocker.state === "blocked") setGuardOpen(true)
  }, [blocker.state])
  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", handler)
    return () => window.removeEventListener("beforeunload", handler)
  }, [dirty])

  // Server limitations can name the control they concern; the footer lines and
  // the highlighted fields below share these targets.
  const problemTargets = useMemo(
    () => new Set(validation ? limitationTargets(validation.limitations) : []),
    [validation],
  )
  const [configFocusRequest, setConfigFocusRequest] = useState<{ scope: string; nonce: number } | null>(null)
  function jumpToTarget(target: string) {
    const node = document.querySelector<HTMLElement>(`[data-editor-target="${target}"]`)
    if (!node) return
    node.scrollIntoView({ behavior: "smooth", block: "center" })
    const control = node.querySelector<HTMLElement>("select, input, button")
    control?.focus({ preventScroll: true })
  }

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
        ? "可以保存；运行在实验详情页提交。"
        : validationLines.length
          ? ""
          : "可保存为草稿；当前配置暂不可运行。"
    : staleValidation
      ? validate.isPending
        ? "配置已修改，正在重新校验…"
        : "配置已修改，校验结果已过期。"
      : validationSeen
        ? "配置已变更，请重新校验。"
        : autoValidateReady
          ? "正在准备校验…"
          : "保存前需要校验配置。"
  const saveBlocked = !name.trim()
    ? "请填写实验名称"
    : !validation
      ? validate.isPending || staleValidation
        ? "正在重新校验，请稍候"
        : validationSeen
          ? "配置已变更，请重新校验"
          : "请先校验配置"
      : !validation.valid
        ? "配置未通过校验"
        : undefined
  const busy = validate.isPending || save.isPending

  return (
    <div className="ui-root">
      <PageHeader
        title={editId ? "编辑实验配置" : "新建实验"}
        description={
          editId
            ? "修改后重新校验，再保存或提交。"
            : "名称、任务与数据集在同一页完成，微调/评估再绑定源模型；保存后在实验详情页提交训练。"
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
              checkpointRequired || federated ? "xl:grid-cols-4" : "xl:grid-cols-3",
            )}
          >
            <p className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-full">
              这里是实验绑定：任务类型、数据集或联邦划分、源模型。训练参数在下方「任务配置」里调整。
            </p>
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
                  <NativeSelectOption key={option.token} value={option.token}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {fineTuning && (
              <Field>
                <FieldLabel htmlFor="experiment-finetune-mode">微调方式</FieldLabel>
                <NativeSelect
                  id="experiment-finetune-mode"
                  aria-label="微调方式"
                  className="w-full"
                  disabled={!configText.trim()}
                  title={!configText.trim() ? "请先选择数据集生成配置" : undefined}
                  value={variant}
                  onChange={(event) => changeFineTuneMode(event.target.value as FineTuneVariant)}
                >
                  {fineTuneVariantOptions.map((option) => (
                    <NativeSelectOption key={option.value} value={option.value}>
                      {option.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {variant !== "standard" && <FieldDescription>教师为上方所选源模型。</FieldDescription>}
              </Field>
            )}
            {federated && (
              <>
                <Field
                  data-editor-target="strategy"
                  className={cn(
                    problemTargets.has("strategy") &&
                      "rounded-md bg-destructive/5 ring-2 ring-destructive/30",
                  )}
                >
                  <FieldLabel htmlFor="experiment-federated-strategy">算法</FieldLabel>
                  <NativeSelect
                    id="experiment-federated-strategy"
                    aria-label="算法"
                    aria-invalid={problemTargets.has("strategy") || undefined}
                    className="w-full"
                    value={federatedForm.strategy}
                    onChange={(event) => updateFederated({ strategy: event.target.value, parameters: {} })}
                  >
                    <NativeSelectOption value="">选择算法</NativeSelectOption>
                    {strategies.map((item) => (
                      <NativeSelectOption key={item.name} value={item.name}>
                        {strategyLabel(item.name)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <FieldDescription>
                    {strategyDescription(federatedForm.strategy, selectedStrategy) ?? "算法由训练插件提供。"}
                  </FieldDescription>
                </Field>
                {parameterFields.map((field) => (
                  <Field
                    key={field.name}
                    data-editor-target="strategyParams"
                    className={cn(
                      problemTargets.has("strategyParams") &&
                        "rounded-md bg-destructive/5 ring-2 ring-destructive/30",
                    )}
                  >
                    <FieldLabel htmlFor={`experiment-federated-${field.name}`}>
                      {field.name}
                      {field.required ? "" : "（可选）"}
                    </FieldLabel>
                    <Input
                      id={`experiment-federated-${field.name}`}
                      aria-label={`参数 ${field.name}`}
                      aria-invalid={problemTargets.has("strategyParams") || undefined}
                      inputMode={field.kind === "number" || field.kind === "integer" ? "decimal" : undefined}
                      value={federatedForm.parameters[field.name] ?? ""}
                      onChange={(event) =>
                        updateFederated({
                          parameters: {
                            ...federatedForm.parameters,
                            [field.name]: event.target.value,
                          },
                        })
                      }
                    />
                    <FieldDescription>
                      {fieldDescription(federatedForm.strategy, field) ?? "算法参数。"}
                    </FieldDescription>
                  </Field>
                ))}
                <Field
                  data-editor-target="rounds"
                  className={cn(
                    (roundsInvalid || problemTargets.has("rounds")) &&
                      "rounded-md bg-destructive/5 ring-2 ring-destructive/30",
                  )}
                >
                  <FieldLabel htmlFor="experiment-federated-rounds">轮数</FieldLabel>
                  <Input
                    id="experiment-federated-rounds"
                    aria-label="轮数"
                    aria-invalid={roundsInvalid || problemTargets.has("rounds") || undefined}
                    inputMode="numeric"
                    value={federatedForm.rounds}
                    onChange={(event) => updateFederated({ rounds: event.target.value })}
                  />
                  <FieldDescription>所有客户端训练一次并聚合一次记为一轮。</FieldDescription>
                  {roundsInvalid && (
                    <FieldDescription className="text-destructive">
                      轮数需要是正整数，例如 10。
                    </FieldDescription>
                  )}
                </Field>
                <Field
                  data-editor-target="localEpochs"
                  className={cn(
                    (localEpochsInvalid || problemTargets.has("localEpochs")) &&
                      "rounded-md bg-destructive/5 ring-2 ring-destructive/30",
                  )}
                >
                  <FieldLabel htmlFor="experiment-federated-local-epochs">本地轮数</FieldLabel>
                  <Input
                    id="experiment-federated-local-epochs"
                    aria-label="本地轮数"
                    aria-invalid={localEpochsInvalid || problemTargets.has("localEpochs") || undefined}
                    inputMode="numeric"
                    value={federatedForm.localEpochs}
                    onChange={(event) => updateFederated({ localEpochs: event.target.value })}
                  />
                  <FieldDescription>每个客户端在每轮中本地训练的遍数。</FieldDescription>
                  {localEpochsInvalid && (
                    <FieldDescription className="text-destructive">
                      本地轮数需要是正整数，例如 1。
                    </FieldDescription>
                  )}
                </Field>
              </>
            )}
            {tasksQuery.error && (
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>任务类型列表加载失败，已使用标准任务。</span>
                  <Button variant="outline" size="sm" onClick={() => tasksQuery.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {federated ? (
              <Field className="sm:col-span-2 xl:col-span-1" data-editor-target="federatedSplit">
                <FieldLabel htmlFor="experiment-federated-split">联邦划分</FieldLabel>
                <NativeSelect
                  id="experiment-federated-split"
                  aria-label="联邦划分"
                  aria-required="true"
                  aria-invalid={problemTargets.has("federatedSplit") || undefined}
                  className={cn(
                    "w-full",
                    problemTargets.has("federatedSplit") && "border-destructive ring-2 ring-destructive/30",
                  )}
                  disabled={federatedQuery.isPending}
                  value={federatedSplitId}
                  onChange={(event) => changeFederatedSplit(event.target.value)}
                >
                  <NativeSelectOption value="">选择已保存的联邦划分</NativeSelectOption>
                  {federatedOptions.map((item) => (
                    <NativeSelectOption key={item.id} value={item.id}>
                      {item.name} · {item.dataset} · {item.counts.clients} 个客户端
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription>
                  {selectedFederatedSplit
                    ? `训练成员 ${selectedFederatedSplit.counts.members.toLocaleString()} · 验证 ${selectedFederatedSplit.counts.val} · 测试 ${selectedFederatedSplit.counts.test}`
                    : "训练成员分给多个客户端，验证集和测试集共用。"}
                </FieldDescription>
              </Field>
            ) : (
              <Field className="sm:col-span-2 xl:col-span-1" data-editor-target="dataset">
                <FieldLabel htmlFor="experiment-split">数据集</FieldLabel>
                <NativeSelect
                  id="experiment-split"
                  aria-label="数据集"
                  aria-required="true"
                  aria-invalid={problemTargets.has("dataset") || undefined}
                  className={cn(
                    "w-full",
                    problemTargets.has("dataset") && "border-destructive ring-2 ring-destructive/30",
                  )}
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
            )}
            {(checkpointRequired || federated) && (
              <Field
                className={cn(
                  "sm:col-span-2 xl:col-span-1",
                  problemTargets.has("checkpoint") &&
                    "rounded-md bg-destructive/5 ring-2 ring-destructive/30",
                )}
                data-editor-target="checkpoint"
              >
                <FieldLabel htmlFor="experiment-checkpoint">{federated ? "初始权重" : "源模型"}</FieldLabel>
                <div className="flex items-center gap-1">
                  <Button
                    id="experiment-checkpoint"
                    type="button"
                    variant="outline"
                    aria-haspopup="dialog"
                    aria-invalid={problemTargets.has("checkpoint") || undefined}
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
                    ? federated
                      ? "已绑定初始权重；第一轮从这份权重开始。"
                      : evaluating
                        ? "评估只使用所选数据集的测试集。"
                        : "已绑定权重；模型可在下方修改。"
                    : checkpointQuery.isError
                      ? "所选权重已不存在，请重新选择。"
                      : federated
                        ? "可选；不绑定则从随机初始化开始。"
                        : evaluating
                          ? "必选；评估只使用所选数据集的测试集。"
                          : "必选；微调从这份权重开始训练。"}
                </FieldDescription>
              </Field>
            )}
            {federated && federatedQuery.error && (
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>联邦划分列表加载失败。</span>
                  <Button variant="outline" size="sm" onClick={() => federatedQuery.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {federated && federatedFallback.error && (
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>当前联邦划分读取失败。</span>
                  <Button variant="outline" size="sm" onClick={() => federatedFallback.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {federated && !federatedItems.length && federatedQuery.isSuccess && (
              <Alert className="sm:col-span-2 xl:col-span-full">
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span>需要先建立一个联邦划分。</span>
                  <Button asChild variant="outline" size="sm">
                    <Link to="/data/federated?create=1">前往创建</Link>
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {!federated && splitsQuery.error && (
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
            {!federated && splitFallback.error && (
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
            {!federated && selectedSplit && selectedSplit.execution_ready === false && (
              <Alert variant="destructive" className="sm:col-span-2 xl:col-span-full">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>该数据集尚未就绪，不能用于新实验。请先修正数据集划分。</AlertDescription>
              </Alert>
            )}
            {!federated && !runnableSplits.length && splitsQuery.isSuccess && (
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

          {yamlError && (
            <Alert variant="destructive" role="alert">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-col gap-1">
                <span className="break-all">YAML 解析失败：{yamlError.message}</span>
                <span className="text-xs opacity-80">
                  {showYaml
                    ? "请在下方编辑器修正缩进或语法；修正后自动恢复。"
                    : "已切换到 YAML 视图，修正后属性编辑自动恢复。"}
                </span>
              </AlertDescription>
            </Alert>
          )}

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
              revealRequest={configFocusRequest}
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

          <footer className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div
              className={cn(
                "flex min-w-0 items-start flex-wrap gap-2 text-sm",
                validationLimited
                  ? "text-warning"
                  : validation
                    ? "text-success"
                    : staleValidation
                      ? "text-muted-foreground"
                      : "text-muted-foreground",
              )}
              role="status"
              aria-live="polite"
            >
              {validation
                ? validationLimited && <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                : staleValidation &&
                  (limitationLines(staleValidation).length > 0 || !staleValidation.valid ? (
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 opacity-60" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 opacity-60" aria-hidden="true" />
                  ))}
              <div className="flex min-w-0 flex-col gap-1">
                <span className={cn((validation || staleValidation) && "font-medium")}>
                  {validationTitle ??
                    (staleValidation
                      ? staleValidation.valid && staleValidation.execution_supported
                        ? "修改前的校验已通过"
                        : "修改前的校验未通过"
                      : validationDetail)}
                </span>
                {validationTitle && validationLimited && validationLines.length > 0 && (
                  <ul className="flex flex-col gap-0.5 text-xs font-normal text-muted-foreground">
                    {validationLines.map((line) => {
                      const target = limitationTargets([line.code])[0]
                      return (
                        <li key={`${line.code}:${line.text}`}>
                          {target ? (
                            <button
                              type="button"
                              className="text-left underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                              title="点击定位到相关设置"
                              onClick={() => jumpToTarget(target)}
                            >
                              {line.text}
                            </button>
                          ) : (
                            <span>{line.text}</span>
                          )}
                          {line.componentAction && (
                            <>
                              {" "}
                              <Link to="/components" className="text-primary hover:underline">
                                前往组件库{line.componentAction}
                              </Link>
                            </>
                          )}
                          {line.scope && (
                            <>
                              {" "}
                              <button
                                type="button"
                                className="text-primary underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                                onClick={() =>
                                  setConfigFocusRequest({ scope: line.scope as string, nonce: Date.now() })
                                }
                              >
                                在配置中定位
                              </button>
                            </>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {validationTitle && (!validationLimited || validationLines.length === 0) && (
                  <span className="text-xs text-muted-foreground">{validationDetail}</span>
                )}
                {!validationTitle && staleValidation && (
                  <span className="text-xs text-muted-foreground">
                    {validate.isPending ? "正在按当前配置重新校验…" : "校验完成后会更新这条结果。"}
                  </span>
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
                    federatedSplitId: federated ? federatedSplitId : null,
                    checkpointId: boundCheckpointId || null,
                    fingerprint,
                  })
                }
              >
                {validate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                校验配置
              </Button>
              <Button
                disabled={Boolean(saveBlocked) || busy}
                title={saveBlocked}
                onClick={() => save.mutate()}
              >
                {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                保存草稿
              </Button>
            </div>
          </footer>
          <ErrorNotice error={validate.error ?? save.error} />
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
          <p>当前配置有尚未保存的修改。{switchDescription(pendingTask.type, tasks)}</p>
        </Modal>
      )}
      {guardOpen && blocker.state === "blocked" && (
        <Modal
          title="离开实验编辑？"
          onClose={() => {
            setGuardOpen(false)
            blocker.reset()
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setGuardOpen(false)
                  blocker.reset()
                }}
              >
                继续编辑
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  allowLeave.current = true
                  setGuardOpen(false)
                  blocker.proceed()
                }}
              >
                放弃修改并离开
              </Button>
            </div>
          }
        >
          <p>当前配置还没有保存。离开这一页后，未保存的修改会丢失；先保存草稿可以保留它们。</p>
        </Modal>
      )}
    </div>
  )
}
