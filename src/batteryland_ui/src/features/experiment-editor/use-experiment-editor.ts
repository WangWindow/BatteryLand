import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useBlocker, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../../api/client"
import type { CheckpointBundle, Experiment, FederatedSplit, Page, Split, Validation } from "../../api/types"
import { setModelFromCheckpoint } from "../../lib/checkpoints"
import {
  isRecord,
  nodeify,
  normalizeConfigText,
  parseYamlDocument,
  serializeYaml,
  setDatasetInDocument,
} from "../../lib/config-document"
import {
  type ExperimentMetadata,
  hasExperimentMetadata,
  hydrateExperimentYaml,
  preserveExperimentMetadata,
  readExperimentMetadata,
  updateExperimentMetadata,
} from "../../lib/experiment-document"
import {
  defaultFederatedForm,
  federatedStrategies,
  federatedTask,
  federatedTaskParams,
} from "../../lib/federated"
import { applyFineTuneVariant, type FineTuneVariant, fineTuneVariant } from "../../lib/fine-tune"
import { convertConfigShape, initialConfig } from "../../lib/initial-config"
import { invalidateQueries, qk } from "../../lib/query-keys"
import {
  fallbackTasks,
  taskCapability,
  taskEvaluationOnly,
  taskRegistered,
  taskRequiresCheckpoint,
  taskShape,
} from "../../lib/task-support"
import {
  currentValidation,
  limitationLines,
  type ValidationState,
  type ValidationTarget,
  validationFingerprint,
} from "../../lib/validation"

type ImportPreview = {
  name: string
  text: string
  taskType: string
  includesMetadata: boolean
  metadata: ExperimentMetadata
}

type ValidationRequest = {
  configText: string
  splitId: string
  version: number
  federatedSplitId: string | null
  checkpointId: string | null
  fingerprint: string
}

type RevealRequest = {
  section: string
  target?: ValidationTarget
  nonce: number
}

function taskTypeFromConfig(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.task)) return ""
  return typeof value.task.type === "string" ? value.task.type.trim() : ""
}

function entryTaskType(value: string | null, hasFederatedSplit: boolean): string {
  if (value === "finetune") return "BatteryLifeFinetune"
  if (value === "evaluate") return "BatteryLifeEvaluate"
  if (value === "federated" || (!value && hasFederatedSplit)) return "BatteryLifeFederated"
  return "BatteryLifeRun"
}

async function allPages<T>(
  fetchPage: (page: number, signal?: AbortSignal) => Promise<Page<T>>,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const first = await fetchPage(1, signal)
  const items = [...first.items]
  const pages = Math.ceil(first.total / first.page_size)
  for (let page = 2; page <= pages; page += 1) {
    const next = await fetchPage(page, signal)
    items.push(...next.items)
  }
  return { ...first, items, page_size: items.length }
}

/**
 * YAML is the single source for all authored experiment values. The API's
 * existing name/split/checkpoint fields are derived from its BatteryLand block.
 */
export function useExperimentEditor() {
  const [params] = useSearchParams()
  const editId = params.get("edit")
  const initialSplitId = params.get("split") ?? ""
  const initialFederatedSplitId = params.get("federated_split") ?? ""
  const initialCheckpointId = params.get("checkpoint") ?? ""
  const initialTaskType = entryTaskType(params.get("task"), Boolean(initialFederatedSplitId))
  const navigate = useNavigate()
  const client = useQueryClient()

  const [configText, setConfigText] = useState("")
  const [draftBaseline, setDraftBaseline] = useState("")
  const [validationState, setValidationState] = useState<ValidationState | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<unknown>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pendingTaskTemplate, setPendingTaskTemplate] = useState<string | null>(null)
  const [pendingTaskSourceType, setPendingTaskSourceType] = useState("")
  const [templateSourceTaskType, setTemplateSourceTaskType] = useState(initialTaskType)
  const [templateAppliedType, setTemplateAppliedType] = useState("")
  const [revealRequest, setRevealRequest] = useState<RevealRequest | null>(null)
  const initialized = useRef<string | null>(null)
  const generatedFor = useRef<string | null>(null)
  const checkpointApplied = useRef<string | null>(null)
  const savedDraft = useRef<Experiment | null>(null)
  // Catalog queries can finish after the user has already started authoring YAML.
  const userEditedConfig = useRef(false)

  const parsedConfig = useMemo(() => parseYamlDocument(configText), [configText])
  const yamlError = configText.trim() ? parsedConfig.error : null
  const metadata = useMemo(() => readExperimentMetadata(parsedConfig.value), [parsedConfig.value])
  const hasConfigText = Boolean(configText.trim())
  const splitId = hasConfigText ? (metadata.split?.id ?? "") : initialSplitId
  const federatedSplitId = hasConfigText ? metadata.federatedSplit : initialFederatedSplitId
  const checkpointId = hasConfigText ? metadata.checkpoint : initialCheckpointId
  const useFederatedBinding = hasConfigText
    ? Boolean(metadata.federatedSplit)
    : Boolean(initialFederatedSplitId)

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
    queryFn: ({ signal }) =>
      allPages((page, requestSignal) => api.splits({ page, page_size: 100 }, requestSignal), signal),
  })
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

  const tasks = tasksQuery.data
  const tasksForEditor = tasks ?? fallbackTasks
  const hasFederatedTask =
    Boolean(tasks?.some((task) => task.kind === "federated")) ||
    Boolean(federatedSplitId) ||
    initialTaskType.toLowerCase() === "batterylifefederated"
  const federatedQuery = useQuery({
    queryKey: qk.federatedSplitSelect(),
    queryFn: ({ signal }) =>
      allPages((page, requestSignal) => api.federatedSplits({ page, page_size: 100 }, requestSignal), signal),
    enabled: hasFederatedTask,
  })
  const federatedItems = useMemo(() => federatedQuery.data?.items ?? [], [federatedQuery.data])
  const listFederatedSplit = federatedItems.find((item) => item.id === federatedSplitId)
  const federatedFallback = useQuery({
    queryKey: qk.federatedSplit(federatedSplitId),
    queryFn: ({ signal }) => api.federatedSplit(federatedSplitId, signal),
    enabled:
      hasFederatedTask &&
      Boolean(federatedSplitId) &&
      !federatedQuery.data?.items.some((item) => item.id === federatedSplitId),
  })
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

  const checkpointQuery = useQuery({
    queryKey: qk.checkpoint(checkpointId),
    queryFn: ({ signal }) => api.checkpoint(checkpointId, signal),
    enabled: Boolean(checkpointId),
  })
  const checkpoint: CheckpointBundle | undefined =
    checkpointQuery.data?.id === checkpointId ? checkpointQuery.data : undefined

  const components = useMemo(() => componentsQuery.data ?? [], [componentsQuery.data])
  const runnableSplits = useMemo(
    () => splitsQuery.data?.items.filter((item) => item.execution_ready) ?? [],
    [splitsQuery.data],
  )
  const listSplit = splitsQuery.data?.items.find((item) => item.id === splitId)
  const splitFallback = useQuery({
    queryKey: qk.split(splitId),
    queryFn: ({ signal }) => api.split(splitId, signal),
    enabled: Boolean(splitId) && !listSplit && !splitsQuery.isPending,
  })
  const selectedSplit: Split | undefined =
    listSplit ?? (splitFallback.data?.id === splitId ? splitFallback.data : undefined)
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

  const currentTaskType = taskTypeFromConfig(parsedConfig.value) || initialTaskType
  const draftShape =
    currentTaskType.toLowerCase() === "batterylifefederated"
      ? "federated"
      : taskShape(currentTaskType, tasksForEditor)
  const federated = draftShape === "federated"
  const baselineShape =
    templateSourceTaskType.toLowerCase() === "batterylifefederated"
      ? "federated"
      : taskShape(templateSourceTaskType, tasksForEditor)
  const taskTemplateNeeded =
    draftShape !== baselineShape && currentTaskType !== templateAppliedType && Boolean(configText.trim())
  const fineTuning =
    currentTaskType.toLowerCase() === "batterylifefinetune" || currentTaskType.toLowerCase() === "lpft"
  const variant = useMemo(() => fineTuneVariant(parsedConfig.value), [parsedConfig.value])
  const federatedDescriptor = federatedTask(tasksForEditor)
  const strategies = federatedStrategies(federatedDescriptor)
  const configuredStrategyName =
    isRecord(parsedConfig.value) &&
    isRecord(parsedConfig.value.task) &&
    isRecord(parsedConfig.value.task.params) &&
    isRecord(parsedConfig.value.task.params.strategy) &&
    typeof parsedConfig.value.task.params.strategy.name === "string"
      ? parsedConfig.value.task.params.strategy.name
      : ""
  const selectedStrategy = strategies.find(
    (item) => item.name.toLowerCase() === configuredStrategyName.toLowerCase(),
  )
  const datasetName = useFederatedBinding
    ? (selectedFederatedSplit?.dataset ?? "")
    : (selectedSplit?.name ?? "")
  const checkpointRequired = taskRequiresCheckpoint(currentTaskType, tasksForEditor)
  const evaluating = taskEvaluationOnly(currentTaskType, tasksForEditor)
  const capability = taskCapability(currentTaskType, {
    registered: taskRegistered(currentTaskType, tasksForEditor),
    requiresCheckpoint: checkpointRequired,
    checkpointSelected: Boolean(metadata.checkpoint),
  })

  // Hydrate old drafts once. Newer drafts already carry the canonical YAML block.
  useEffect(() => {
    if (!editId || !existingQuery.data) return
    const key = `edit:${editId}`
    if (initialized.current === key) return
    const normalized = normalizeConfigText(existingQuery.data.config_text)
    const hydrated = hydrateExperimentYaml(normalized, existingQuery.data)
    setConfigText(hydrated)
    setDraftBaseline(hydrated)
    setTemplateSourceTaskType(taskTypeFromConfig(parseYamlDocument(hydrated).value) || initialTaskType)
    const loadedMetadata = readExperimentMetadata(parseYamlDocument(hydrated).value)
    checkpointApplied.current = loadedMetadata.checkpoint || null
    initialized.current = key
  }, [editId, existingQuery.data, initialTaskType])

  // Always provide a YAML starter, even when the route has no data query. A
  // split can be added from the contextual inspector instead of a setup form.
  useEffect(() => {
    if (
      editId ||
      configText.trim() ||
      userEditedConfig.current ||
      componentsQuery.isPending ||
      tasksQuery.isPending
    )
      return
    if (initialSplitId && splitsQuery.isPending) return
    if (initialFederatedSplitId && federatedQuery.isPending) return
    if (initialCheckpointId && checkpointQuery.isPending) return
    if (initialSplitId && !selectedSplit && splitFallback.isPending) return
    if (initialFederatedSplitId && !selectedFederatedSplit && federatedFallback.isPending) return

    const key = [
      "new",
      initialTaskType.toLowerCase(),
      initialSplitId,
      selectedSplit?.version ?? "",
      initialFederatedSplitId,
      initialCheckpointId,
    ].join(":")
    if (generatedFor.current === key) return
    generatedFor.current = key

    const initialShape =
      initialTaskType.toLowerCase() === "batterylifefederated"
        ? "federated"
        : taskShape(initialTaskType, tasksForEditor)
    const initialDescriptor = federatedTask(tasksForEditor)
    const generated = initialConfig(components, datasetName, {
      shape: initialShape,
      taskType: initialTaskType,
      taskParams:
        initialShape === "federated"
          ? federatedTaskParams(defaultFederatedForm(initialDescriptor), initialDescriptor)
          : undefined,
    })
    const source = useFederatedBinding ? selectedFederatedSplit?.name : selectedSplit?.name
    let text = updateExperimentMetadata(generated, {
      name: source ? `${source} 实验` : "",
      ...(initialFederatedSplitId
        ? { federatedSplit: initialFederatedSplitId }
        : initialSplitId
          ? {
              split: {
                id: initialSplitId,
                version: selectedSplit?.version ?? 0,
              },
            }
          : {}),
      ...(initialCheckpointId ? { checkpoint: initialCheckpointId } : {}),
    })
    if (checkpoint && initialCheckpointId) {
      text = setModelFromCheckpoint(text, checkpoint.model)
      checkpointApplied.current = checkpoint.id
    }
    setConfigText(text)
    setDraftBaseline(text)
    setTemplateSourceTaskType(taskTypeFromConfig(parseYamlDocument(text).value) || initialTaskType)
  }, [
    checkpoint,
    checkpointQuery.isPending,
    components,
    componentsQuery.isPending,
    configText,
    datasetName,
    editId,
    federatedFallback.isPending,
    federatedQuery.isPending,
    initialCheckpointId,
    initialFederatedSplitId,
    initialSplitId,
    initialTaskType,
    selectedFederatedSplit,
    selectedSplit,
    splitFallback.isPending,
    splitsQuery.isPending,
    tasksForEditor,
    tasksQuery.isPending,
    useFederatedBinding,
  ])

  // A deep-linked checkpoint may arrive after the initial starter YAML.
  useEffect(() => {
    if (editId || !checkpoint || !configText.trim()) return
    if (checkpointApplied.current === checkpoint.id || configText !== draftBaseline) return
    const next = updateExperimentMetadata(setModelFromCheckpoint(configText, checkpoint.model), {
      checkpoint: checkpoint.id,
    })
    if (next === configText) return
    checkpointApplied.current = checkpoint.id
    setConfigText(next)
    setDraftBaseline(next)
  }, [checkpoint, configText, draftBaseline, editId])

  const splitReference = useFederatedBinding
    ? `federated:${federatedSplitId}`
    : `split:${metadata.split?.id ?? ""}:${metadata.split?.version ?? 0}`
  const fingerprint = validationFingerprint(configText, splitReference, metadata.checkpoint)
  const fingerprintRef = useRef(fingerprint)
  fingerprintRef.current = fingerprint
  const validation = currentValidation(validationState, fingerprint)
  const staleValidation =
    validationState && validationState.fingerprint !== fingerprint ? validationState.validation : null

  const validateBlocked = !metadata.name.trim()
    ? "请在 batteryland.name 填写实验名称"
    : !configText.trim()
      ? "请先编辑或导入 YAML 配置"
      : yamlError
        ? "请先修复 YAML"
        : metadata.split && metadata.federatedSplit
          ? "普通数据划分和联邦划分只能填写一个"
          : useFederatedBinding
            ? !federatedSplitId
              ? "请在 YAML 中填写联邦划分 ID"
              : !selectedFederatedSplit
                ? "联邦划分尚未加载"
                : undefined
            : !metadata.split
              ? "请在 YAML 中选择或填写数据划分"
              : !selectedSplit
                ? "数据划分尚未加载"
                : selectedSplit.execution_ready === false
                  ? "数据划分尚未就绪"
                  : undefined

  const validationRequest = useMemo<ValidationRequest>(
    () => ({
      configText,
      splitId: useFederatedBinding ? "" : (metadata.split?.id ?? ""),
      version: useFederatedBinding ? 0 : (metadata.split?.version ?? 0),
      federatedSplitId: useFederatedBinding ? federatedSplitId : null,
      checkpointId: metadata.checkpoint || null,
      fingerprint,
    }),
    [
      configText,
      federatedSplitId,
      fingerprint,
      metadata.checkpoint,
      metadata.split?.id,
      metadata.split?.version,
      useFederatedBinding,
    ],
  )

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

  const updateConfig = useCallback((text: string) => {
    userEditedConfig.current = true
    setConfigText(text)
  }, [])

  function validateCurrent() {
    if (validateBlocked) return
    validate.mutate(validationRequest)
  }

  function selectCheckpoint(bundle: CheckpointBundle) {
    if (yamlError) return
    const next = updateExperimentMetadata(setModelFromCheckpoint(configText, bundle.model), {
      checkpoint: bundle.id,
    })
    if (next === configText) return
    checkpointApplied.current = bundle.id
    updateConfig(next)
    setPickerOpen(false)
  }

  function clearCheckpoint() {
    if (yamlError) return
    updateConfig(updateExperimentMetadata(configText, { checkpoint: null }))
    checkpointApplied.current = null
  }

  function applyTaskTemplate(type: string, sourceType = currentTaskType) {
    if (yamlError) return
    const shape =
      type.toLowerCase() === "batterylifefederated" ? "federated" : taskShape(type, tasksForEditor)
    const descriptor = shape === "federated" ? federatedTask(tasksForEditor) : undefined
    const source = parseYamlDocument(configText)
    if (source.error) return
    const sourceTaskType = taskTypeFromConfig(source.value)
    const sourceText =
      sourceTaskType && sourceType && sourceTaskType !== sourceType
        ? (() => {
            const document = source.document.clone()
            const task = isRecord(source.value.task) ? source.value.task : {}
            document.setIn(["task"], nodeify(document, { ...task, type: sourceType }))
            return serializeYaml(document)
          })()
        : configText
    const text = convertConfigShape(sourceText, components, datasetName, {
      shape,
      taskType: type,
      taskParams:
        shape === "federated" ? federatedTaskParams(defaultFederatedForm(descriptor), descriptor) : undefined,
    })
    updateConfig(text)
    setTemplateAppliedType(type)
    setTemplateSourceTaskType(type)
    setPendingTaskTemplate(null)
    setPendingTaskSourceType("")
  }

  function requestTaskTemplate(type: string, sourceType = currentTaskType) {
    if (!type || yamlError) return
    const sourceShape =
      sourceType.toLowerCase() === "batterylifefederated"
        ? "federated"
        : taskShape(sourceType, tasksForEditor)
    const targetShape =
      type.toLowerCase() === "batterylifefederated" ? "federated" : taskShape(type, tasksForEditor)
    if (sourceShape === targetShape) {
      const parsed = parseYamlDocument(configText)
      if (parsed.error) return
      const task = isRecord(parsed.value.task) ? parsed.value.task : {}
      parsed.document.setIn(["task"], nodeify(parsed.document, { ...task, type }))
      updateConfig(serializeYaml(parsed.document))
      setTemplateSourceTaskType(type)
      setPendingTaskTemplate(null)
      return
    }
    if (dirty) {
      setPendingTaskTemplate(type)
      setPendingTaskSourceType(sourceType)
      return
    }
    applyTaskTemplate(type, sourceType)
  }

  function applyFineTuneMode(next: FineTuneVariant) {
    if (!fineTuning || yamlError) return
    updateConfig(applyFineTuneVariant(configText, next, components))
  }

  function changeFederatedSplit(id: string) {
    if (yamlError) return
    const splitToUse =
      federatedItems.find((item) => item.id === id) ??
      (federatedFallback.data?.id === id ? federatedFallback.data : undefined)
    if (!splitToUse) return
    const parsed = parseYamlDocument(configText)
    if (parsed.error) return
    const document = parsed.document.clone()
    setDatasetInDocument(document, splitToUse.dataset)
    const text = updateExperimentMetadata(serializeYaml(document), {
      name: metadata.name.trim() ? metadata.name : `${splitToUse.name} 实验`,
      federatedSplit: id,
    })
    updateConfig(text)
  }

  function changeSplit(id: string) {
    if (yamlError) return
    const splitToUse =
      splitsQuery.data?.items.find((item) => item.id === id) ??
      (splitFallback.data?.id === id ? splitFallback.data : undefined)
    if (!splitToUse) return
    const parsed = parseYamlDocument(configText)
    if (parsed.error) return
    const document = parsed.document.clone()
    setDatasetInDocument(document, splitToUse.name)
    const text = updateExperimentMetadata(serializeYaml(document), {
      name: metadata.name.trim() ? metadata.name : `${splitToUse.name} 实验`,
      split: { id: splitToUse.id, version: splitToUse.version },
    })
    updateConfig(text)
  }

  async function chooseImport(file: File) {
    setImportError(null)
    setImportPreview(null)
    try {
      const text = await file.text()
      const parsed = parseYamlDocument(text)
      if (parsed.error) throw parsed.error
      setImportPreview({
        name: file.name,
        text,
        taskType: taskTypeFromConfig(parsed.value),
        includesMetadata: hasExperimentMetadata(parsed.value),
        metadata: readExperimentMetadata(parsed.value),
      })
    } catch (error) {
      setImportError(error instanceof Error ? error : new Error(String(error)))
    }
  }

  function applyImport() {
    if (!importPreview) return
    updateConfig(
      importPreview.includesMetadata
        ? importPreview.text
        : preserveExperimentMetadata(importPreview.text, configText),
    )
    if (importPreview.taskType) setTemplateSourceTaskType(importPreview.taskType)
    setImportPreview(null)
  }

  function bodyFor(result: Validation) {
    const base = {
      // Keep this byte-for-byte identical to batteryland.name in config_text:
      // the server verifies that the outer request agrees with the YAML source.
      name: metadata.name,
      config_text: configText,
      split_text: result.split_text,
      receipt: result.receipt,
      checkpoint_id: metadata.checkpoint || null,
    }
    return metadata.federatedSplit
      ? { ...base, federated_split_id: metadata.federatedSplit }
      : {
          ...base,
          split_id: metadata.split?.id,
          split_version: metadata.split?.version,
        }
  }

  async function writeDraft(result: Validation): Promise<Experiment> {
    if (!metadata.name.trim()) throw new Error("请在 batteryland.name 填写实验名称")
    if (!metadata.federatedSplit && !metadata.split) {
      throw new Error("请在 YAML 中选择或填写数据划分")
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

  const autoRequested = useRef("")
  const autoValidateReady =
    !validateBlocked &&
    Boolean(configText.trim()) &&
    !validate.isPending &&
    validationState?.fingerprint !== fingerprint
  useEffect(() => {
    if (!autoValidateReady || autoRequested.current === fingerprint) return
    const timer = window.setTimeout(() => {
      autoRequested.current = fingerprint
      validate.mutate(validationRequest)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [autoValidateReady, fingerprint, validate, validationRequest])

  const dirty = configText !== draftBaseline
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
  const saveBlocked = !metadata.name.trim()
    ? "请在 batteryland.name 填写实验名称"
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

  function jumpToTarget(target: ValidationTarget) {
    const section =
      target === "dataset" || target === "federatedSplit"
        ? "batteryland"
        : target === "checkpoint"
          ? "batteryland"
          : "task"
    setRevealRequest({ section, target, nonce: Date.now() })
  }

  function jumpToScope(scope: string) {
    setRevealRequest({ section: scope, nonce: Date.now() })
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
    tasks: tasksForEditor,
    components,
    devices,
    metadata,
    name: metadata.name,
    currentTaskType,
    checkpointRequired,
    evaluating,
    checkpointId: metadata.checkpoint,
    checkpoint,
    checkpointLoading: checkpointQuery.isPending,
    checkpointError: checkpointQuery.isError,
    pickerOpen,
    setPickerOpen,
    selectCheckpoint,
    clearCheckpoint,
    splitId: metadata.split?.id ?? "",
    splitOptions,
    selectedSplit,
    changeSplit,
    federatedSplitId: metadata.federatedSplit,
    federatedOptions,
    selectedFederatedSplit,
    changeFederatedSplit,
    useFederatedBinding,
    configText,
    updateConfig,
    parsedConfig,
    yamlError,
    datasetNames,
    federated,
    strategies,
    selectedStrategy,
    capability,
    fineTuning,
    variant,
    applyFineTuneMode,
    taskTemplateNeeded,
    baselineTaskType: templateSourceTaskType,
    pendingTaskTemplate,
    setPendingTaskTemplate,
    requestTaskTemplate,
    applyPendingTaskTemplate: () => {
      if (pendingTaskTemplate) {
        applyTaskTemplate(pendingTaskTemplate, pendingTaskSourceType || templateSourceTaskType)
      }
    },
    validation,
    staleValidation,
    validationState,
    validationLimited,
    validationTitle,
    validationLines,
    validationDetail,
    validationSeen,
    validateBlocked,
    saveBlocked,
    autoValidateReady,
    busy,
    validate,
    validateCurrent,
    save,
    fingerprint,
    jumpToTarget,
    jumpToScope,
    revealRequest,
    importPreview,
    importError,
    chooseImport,
    applyImport,
    setImportPreview,
    dirty,
    blocker,
    guardOpen,
    setGuardOpen,
    allowLeave,
  }
}

export type EditorController = ReturnType<typeof useExperimentEditor>
