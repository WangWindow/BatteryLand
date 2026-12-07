import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import { useBlocker, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../../api/client"
import type { CheckpointBundle, Experiment, FederatedSplit, Split, Validation } from "../../api/types"
import { setModelFromCheckpoint } from "../../lib/checkpoints"
import {
  isRecord,
  normalizeConfigText,
  parseYamlDocument,
  serializeYaml,
  setDatasetInDocument,
} from "../../lib/config-document"
import {
  applyFederatedTask,
  defaultFederatedForm,
  federatedFormFromConfig,
  federatedStrategies,
  federatedTask,
  federatedTaskParams,
  strategyFields,
} from "../../lib/federated"
import { applyFineTuneVariant, type FineTuneVariant, fineTuneVariant } from "../../lib/fine-tune"
import { convertConfigShape, initialConfig } from "../../lib/initial-config"
import { invalidateQueries, qk } from "../../lib/query-keys"
import {
  fallbackTasks,
  type TaskOption,
  taskCapability,
  taskEvaluationOnly,
  taskOptions,
  taskRegistered,
  taskRequiresCheckpoint,
  taskShape,
} from "../../lib/task-support"
import {
  currentValidation,
  limitationLines,
  limitationTargets,
  type ValidationState,
  type ValidationTarget,
  validationFingerprint,
} from "../../lib/validation"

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

/**
 * All editor state and behaviour in one controller object.  The page and the
 * section components (bindings, footer, outline) are views over it.
 */
export function useExperimentEditor() {
  const [params] = useSearchParams()
  const editId = params.get("edit")
  const navigate = useNavigate()
  const client = useQueryClient()

  const componentsQuery = useQuery({
    queryKey: qk.components(),
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const tasksQuery = useQuery({
    queryKey: qk.trainingTasks(),
    queryFn: ({ signal }) => api.tasks(signal),
    staleTime: 300_000,
  })
  const splitsQuery = useQuery({
    queryKey: qk.splitSelect(),
    queryFn: ({ signal }) => api.splits({ page_size: 100 }, signal),
  })
  // Device metadata is loaded once. It is not polled and never blocks the editor.
  const resourcesQuery = useQuery({
    queryKey: qk.resources(),
    queryFn: ({ signal }) => api.resources(signal),
    staleTime: 300_000,
  })
  const existingQuery = useQuery({
    queryKey: qk.experiment(editId),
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
  const [revealRequest, setRevealRequest] = useState<{
    section: string
    target?: string
    nonce: number
  } | null>(null)
  const initialized = useRef<string | null>(null)
  const generatedFor = useRef<string | null>(null)
  const checkpointApplied = useRef<string | null>(null)
  const savedDraft = useRef<Experiment | null>(null)

  // Federated splits are only listed when the provider declares the task, so an
  // ordinary editor never asks for them.
  const hasFederatedTask = Boolean(tasksQuery.data?.some((task) => task.kind === "federated"))
  const federatedQuery = useQuery({
    queryKey: qk.federatedSplitSelect(),
    queryFn: ({ signal }) => api.federatedSplits({ page_size: 100 }, signal),
    enabled: hasFederatedTask,
  })
  const federatedFallback = useQuery({
    queryKey: qk.federatedSplit(federatedSplitId),
    queryFn: ({ signal }) => api.federatedSplit(federatedSplitId, signal),
    enabled:
      hasFederatedTask &&
      Boolean(federatedSplitId) &&
      !federatedQuery.data?.items.some((item) => item.id === federatedSplitId),
  })

  const checkpointQuery = useQuery({
    queryKey: qk.checkpoint(checkpointId),
    queryFn: ({ signal }) => api.checkpoint(checkpointId, signal),
    enabled: Boolean(checkpointId),
  })
  const checkpoint: CheckpointBundle | undefined =
    checkpointQuery.data?.id === checkpointId ? checkpointQuery.data : undefined

  const components = useMemo(() => componentsQuery.data ?? [], [componentsQuery.data])
  const runnableSplits = splitsQuery.data?.items.filter((item) => item.execution_ready) ?? []
  const listSplit = splitsQuery.data?.items.find((item) => item.id === splitId)
  const splitFallback = useQuery({
    queryKey: qk.split(splitId),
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
  const federatedItems = useMemo(() => federatedQuery.data?.items ?? [], [federatedQuery.data])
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

  function bodyFor(result: Validation) {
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
      invalidateQueries(client, qk.experimentsPrefix())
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
  // the highlighted fields share these targets.
  const problemTargets = useMemo(
    () => new Set(validation ? limitationTargets(validation.limitations) : []),
    [validation],
  )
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

  /** Jump from a limitation line to the unified outline section and control. */
  function jumpToTarget(target: ValidationTarget) {
    setRevealRequest({ section: targetSection(target), target, nonce: Date.now() })
  }

  /** Jump from a "在配置中定位" line to the component scope it concerns. */
  function jumpToScope(scope: string) {
    setRevealRequest({ section: scope === "datafactory" ? "data" : scope, nonce: Date.now() })
  }

  const datasetNames = useMemo(
    () => [
      ...new Set(
        [
          ...(splitsQuery.data?.items ?? []).map((item) => item.name),
          ...(selectedSplit ? [selectedSplit.name] : []),
          ...federatedItems.map((item) => item.dataset),
        ].filter(Boolean),
      ),
    ],
    [splitsQuery.data, selectedSplit, federatedItems],
  )

  return {
    editId,
    queries: {
      componentsQuery,
      tasksQuery,
      splitsQuery,
      resourcesQuery,
      existingQuery,
      federatedQuery,
      federatedFallback,
      splitFallback,
    },
    tasks: tasks ?? fallbackTasks,
    components,
    devices,
    // bindings
    name,
    setName,
    taskType,
    currentTaskType,
    options,
    selectedTaskToken,
    requestTaskType,
    fineTuning,
    variant,
    changeFineTuneMode,
    fineTuneDisabled: !configText.trim(),
    federated,
    federatedForm,
    strategies,
    selectedStrategy,
    parameterFields,
    roundsInvalid,
    localEpochsInvalid,
    updateFederated,
    checkpointRequired,
    evaluating,
    checkpointId,
    checkpoint,
    checkpointLoading: checkpointQuery.isPending,
    checkpointError: checkpointQuery.isError,
    pickerOpen,
    setPickerOpen,
    selectCheckpoint,
    clearCheckpoint,
    splitId,
    splitOptions,
    selectedSplit,
    changeSplit,
    federatedSplitId,
    federatedOptions,
    selectedFederatedSplit,
    changeFederatedSplit,
    // config
    configText,
    updateConfig,
    parsedConfig,
    yamlError,
    showYaml,
    setShowYaml,
    // yaml hints
    datasetNames,
    // validation
    validation,
    staleValidation,
    validationState,
    validationLimited,
    validationTitle,
    validationLines,
    validationDetail,
    validationSeen,
    problemTargets,
    validateBlocked,
    saveBlocked,
    autoValidateReady,
    busy,
    validate,
    save,
    fingerprint,
    jumpToTarget,
    jumpToScope,
    revealRequest,
    capability,
    capabilityClass,
    // import
    importPreview,
    importError,
    chooseImport,
    applyImport,
    setImportPreview,
    // guard + modals
    dirty,
    blocker,
    guardOpen,
    setGuardOpen,
    allowLeave,
    pendingTask,
    setPendingTask,
    applyTaskType,
  }
}

export type EditorController = ReturnType<typeof useExperimentEditor>

/** Which unified outline section a validation target lives in. */
function targetSection(target: ValidationTarget): string {
  switch (target) {
    case "dataset":
    case "federatedSplit":
      return "data"
    case "checkpoint":
    case "strategy":
    case "strategyParams":
    case "rounds":
    case "localEpochs":
    case "split":
      return "task"
    default:
      return target
  }
}
