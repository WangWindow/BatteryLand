import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useBlocker, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../../api/client"
import type { CheckpointBundle, Experiment, FederatedSplit, Page, Split, Validation } from "../../api/types"
import { normalizeConfigText, parseYamlDocument } from "../../lib/config-document"
import { invalidateQueries, qk } from "../../lib/query-keys"
import { limitationTargets, type ValidationTarget } from "../../lib/validation"
import type { CompletionOption } from "./completion"
import { localDiagnostics } from "./diagnostics"
import {
  type ComponentDescriptor,
  collectComponentPairs,
  componentKey,
  componentTypeOptions,
  type JsonSchema,
  readEnvelope,
  skeletonFromSchema,
  taskForDeepLink,
} from "./schema-model"
import { bindCheckpoint, bindFederatedSplit, bindSplit, setScalarAtPath, type TextEdit } from "./transactions"
import type { PendingEdit, RevealRequest } from "./yaml-pane"

type ImportPreview = {
  fileName: string
  text: string
  name: string
  split: string
  checkpoint: string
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

export type PendingBinding =
  | { kind: "split"; split: Split }
  | { kind: "federatedSplit"; split: FederatedSplit }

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
  return { ...first, items }
}

function applyTransactions(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((left, right) => right.from - left.from || right.to - left.to)
  let result = text
  for (const edit of sorted) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to)
  return result
}

function fingerprintFor(text: string, splitReference: string, checkpoint: string): string {
  return `${splitReference}\u0000${checkpoint}\u0000${text}`
}

function limitationPath(target: ValidationTarget): Array<string | number> {
  switch (target) {
    case "split":
    case "dataset":
      return ["batteryland", "split"]
    case "federatedSplit":
      return ["batteryland", "federated_split"]
    case "checkpoint":
      return ["batteryland", "checkpoint"]
    case "strategy":
      return ["task", "params", "strategy"]
    case "strategyParams":
      return ["task", "params", "strategy", "parameters"]
    case "rounds":
      return ["task", "params", "rounds"]
    case "localEpochs":
      return ["task", "params", "local_epochs"]
  }
}

/** YAML is the only authored experiment value; the envelope fields feed validation/save. */
export function useExperimentEditor() {
  const [params] = useSearchParams()
  const editId = params.get("edit")
  const templateId = editId ? null : params.get("template")
  const navigate = useNavigate()
  const client = useQueryClient()

  const [configText, setConfigText] = useState("")
  const [draftBaseline, setDraftBaseline] = useState("")
  const [documentReady, setDocumentReady] = useState(false)
  const [validationState, setValidationState] = useState<{
    validation: Validation
    fingerprint: string
  } | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<unknown>(null)
  const [pendingEdit, setPendingEdit] = useState<PendingEdit | null>(null)
  const [pendingBinding, setPendingBinding] = useState<PendingBinding | null>(null)
  const [reveal, setReveal] = useState<RevealRequest | null>(null)
  const [cursorPath, setCursorPath] = useState<Array<string | number>>([])
  const [assetRequests, setAssetRequests] = useState({ checkpoint: false, federatedSplit: false })
  const [guardOpen, setGuardOpen] = useState(false)
  const allowLeave = useRef(false)
  const userEdited = useRef(false)
  const initialized = useRef<string | null>(null)
  const deepLinkVersionApplied = useRef(false)
  const autoRequested = useRef("")
  const savedDraft = useRef<Experiment | null>(null)

  const configSchemaQuery = useQuery({
    queryKey: qk.trainingConfigSchema(),
    queryFn: ({ signal }) => api.configSchema(signal),
    staleTime: 300_000,
  })
  const tasksQuery = useQuery({
    queryKey: qk.trainingTasks(),
    queryFn: ({ signal }) => api.tasks(signal),
    staleTime: 300_000,
  })
  const componentsQuery = useQuery({
    queryKey: qk.components(),
    queryFn: ({ signal }) => api.components(signal),
    staleTime: 300_000,
  })
  const splitsQuery = useQuery({
    queryKey: qk.splitSelect(),
    queryFn: ({ signal }) =>
      allPages((page, requestSignal) => api.splits({ page, page_size: 100 }, requestSignal), signal),
    staleTime: 60_000,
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
  const templateQuery = useQuery({
    queryKey: qk.experimentTemplate(templateId),
    queryFn: ({ signal }) => api.experiment(templateId as string, signal),
    enabled: Boolean(templateId),
  })

  const envelope = useMemo(() => readEnvelope(configText), [configText])
  const parsed = useMemo(() => parseYamlDocument(configText), [configText])
  const yamlError = configText.trim() ? parsed.error : null
  const tasks = useMemo(() => tasksQuery.data ?? [], [tasksQuery.data])
  const components = useMemo(() => componentsQuery.data ?? [], [componentsQuery.data])
  const schema = (configSchemaQuery.data ?? {}) as JsonSchema

  const taskDescriptor = useMemo(
    () => tasks.find((task) => task.type.toLowerCase() === envelope.taskType.toLowerCase()),
    [envelope.taskType, tasks],
  )
  const federatedNeeded =
    Boolean(params.get("federated_split")) ||
    Boolean(envelope.federatedSplit) ||
    taskDescriptor?.kind === "federated" ||
    (cursorPath[0] === "batteryland" && cursorPath[1] === "federated_split") ||
    assetRequests.federatedSplit
  const checkpointNeeded =
    Boolean(envelope.checkpoint) ||
    Boolean(taskDescriptor?.requires_checkpoint) ||
    (cursorPath[0] === "batteryland" && cursorPath[1] === "checkpoint") ||
    assetRequests.checkpoint

  const federatedQuery = useQuery({
    queryKey: qk.federatedSplitSelect(),
    queryFn: ({ signal }) =>
      allPages((page, requestSignal) => api.federatedSplits({ page, page_size: 100 }, requestSignal), signal),
    enabled: federatedNeeded,
    staleTime: 60_000,
  })
  const checkpointsQuery = useQuery({
    queryKey: qk.editorCheckpoints(),
    queryFn: ({ signal }) =>
      allPages((page, requestSignal) => api.checkpoints({ page, page_size: 100 }, requestSignal), signal),
    enabled: checkpointNeeded,
    staleTime: 60_000,
  })

  const pairs = useMemo(
    () =>
      collectComponentPairs(configText).filter(([scope, type]) =>
        componentTypeOptions(schema, scope).some(
          (option) => option.type.toLowerCase() === type.toLowerCase(),
        ),
      ),
    [configText, schema],
  )
  const componentSchemaQueries = useQueries({
    queries: pairs.map(([scope, type]) => ({
      queryKey: qk.componentSchema(scope, type),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.componentSchema(scope, type, signal),
      staleTime: 300_000,
      retry: 1,
    })),
  })
  const componentSchemas = useMemo(() => {
    const result: Record<string, ComponentDescriptor> = {}
    pairs.forEach(([scope, type], index) => {
      const data = componentSchemaQueries[index]?.data
      if (data && typeof data === "object") {
        result[componentKey(scope, type)] = data as ComponentDescriptor
      }
    })
    return result
  }, [componentSchemaQueries, pairs])

  const declarationsPending = configSchemaQuery.isPending || tasksQuery.isPending || componentsQuery.isPending
  const declarationsError = configSchemaQuery.error ?? tasksQuery.error ?? componentsQuery.error
  const declarationsReady = configSchemaQuery.isSuccess && tasksQuery.isSuccess && componentsQuery.isSuccess

  const diagnostics = useMemo(() => {
    if (!declarationsReady) return []
    return localDiagnostics(configText, { schema, tasks, componentSchemas })
  }, [componentSchemas, configText, declarationsReady, schema, tasks])

  // New documents are created only after every declaration request settles
  // successfully; deep links are precise insertions into that skeleton.
  useEffect(() => {
    if (editId || templateId || !declarationsReady || initialized.current === "new") return
    const taskParam = params.get("task") ?? ""
    const linkedTask = taskForDeepLink(tasks, taskParam)
    const splitId = params.get("split") ?? ""
    const federatedSplitId = params.get("federated_split") ?? ""
    const checkpointId = params.get("checkpoint") ?? ""
    let text = skeletonFromSchema(schema)
    if (linkedTask) text = applyTransactions(text, setScalarAtPath(text, ["task", "type"], linkedTask.type))
    if (checkpointId) text = applyTransactions(text, bindCheckpoint(text, checkpointId))
    if (federatedSplitId) {
      text = applyTransactions(text, bindFederatedSplit(text, federatedSplitId).edits)
    } else if (splitId) {
      const split = splitsQuery.data?.items.find((item) => item.id === splitId)
      text = applyTransactions(
        text,
        bindSplit(text, {
          split: split ?? { id: splitId, name: "", version: 0 },
          version: split ? split.version : null,
        }).edits,
      )
    }
    initialized.current = "new"
    setConfigText(text)
    setDraftBaseline(text)
    setDocumentReady(true)
  }, [declarationsReady, editId, params, schema, splitsQuery.data, tasks, templateId])

  // A template becomes the starting document once, after the declarations
  // settle. It never rewrites the stored text; split/checkpoint/task deep links
  // are intentionally not combined with it.
  useEffect(() => {
    if (!templateId || !templateQuery.data || !declarationsReady) return
    const key = `template:${templateId}`
    if (initialized.current === key || userEdited.current || configText.trim()) return
    const text = normalizeConfigText(templateQuery.data.config_text)
    initialized.current = key
    setConfigText(text)
    setDraftBaseline(text)
    setDocumentReady(true)
  }, [configText, declarationsReady, templateId, templateQuery.data])

  // Editing keeps the saved text (with the retired factory name normalised)
  // and does not replace it with a skeleton.
  useEffect(() => {
    if (!editId || !existingQuery.data || initialized.current === `edit:${editId}`) return
    const text = normalizeConfigText(existingQuery.data.config_text)
    initialized.current = `edit:${editId}`
    setConfigText(text)
    setDraftBaseline(text)
    setDocumentReady(true)
  }, [editId, existingQuery.data])

  // A deep-linked split can arrive after the skeleton (the split list is not a
  // declaration request). Only the version of the untouched skeleton is filled.
  useEffect(() => {
    if (editId || deepLinkVersionApplied.current || !documentReady) return
    const splitId = params.get("split") ?? ""
    if (!splitId || !splitsQuery.data) return
    const split = splitsQuery.data.items.find((item) => item.id === splitId)
    deepLinkVersionApplied.current = true
    if (!split || configText !== draftBaseline) return
    if (envelope.split?.id !== splitId || envelope.split.version !== null) return
    const next = applyTransactions(
      configText,
      setScalarAtPath(configText, ["batteryland", "split", "version"], split.version),
    )
    setConfigText(next)
    setDraftBaseline(next)
  }, [configText, documentReady, draftBaseline, editId, envelope.split, params, splitsQuery.data])

  const splitReference = envelope.federatedSplit
    ? `federated:${envelope.federatedSplit}`
    : `split:${envelope.split?.id ?? ""}:${envelope.split?.version ?? 0}`
  const fingerprint = fingerprintFor(configText, splitReference, envelope.checkpoint)
  const fingerprintRef = useRef(fingerprint)
  fingerprintRef.current = fingerprint
  const validation = validationState?.fingerprint === fingerprint ? validationState.validation : null
  const staleValidation =
    validationState && validationState.fingerprint !== fingerprint ? validationState.validation : null

  const splitOptions = useMemo(
    () => (splitsQuery.data?.items ?? []).filter((item) => item.execution_ready),
    [splitsQuery.data],
  )
  const federatedOptions = useMemo(() => federatedQuery.data?.items ?? [], [federatedQuery.data])
  const checkpoints = useMemo(() => checkpointsQuery.data?.items ?? [], [checkpointsQuery.data])
  const devices = useMemo(
    () =>
      (resourcesQuery.data ?? []).flatMap(
        (node) => node.resources.gpus?.map((gpu) => `cuda:${gpu.cuda_index}`) ?? [],
      ),
    [resourcesQuery.data],
  )

  const templatePending = Boolean(templateId && templateQuery.isPending)
  const templateError = templateId ? templateQuery.error : null
  const validateBlocked = templatePending
    ? "模板实验正在加载"
    : templateError
      ? "模板实验暂不可用"
      : !declarationsReady
        ? "训练声明尚未就绪"
        : !configText.trim()
          ? "请先编辑或导入 YAML 配置"
          : yamlError
            ? "请先修复 YAML"
            : !envelope.taskType
              ? "请先选择任务类型"
              : !envelope.name.trim()
                ? "请在 batteryland.name 填写实验名称"
                : !envelope.split && !envelope.federatedSplit
                  ? "请选择数据划分"
                  : envelope.split && envelope.split.version === null
                    ? "请补全 batteryland.split.version"
                    : undefined

  const validationRequest = useMemo<ValidationRequest>(
    () => ({
      configText,
      splitId: envelope.federatedSplit ? "" : (envelope.split?.id ?? ""),
      version: envelope.federatedSplit ? 0 : (envelope.split?.version ?? 0),
      federatedSplitId: envelope.federatedSplit || null,
      checkpointId: envelope.checkpoint || null,
      fingerprint,
    }),
    [
      configText,
      envelope.checkpoint,
      envelope.federatedSplit,
      envelope.split?.id,
      envelope.split?.version,
      fingerprint,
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
    }, 700)
    return () => window.clearTimeout(timer)
  }, [autoValidateReady, fingerprint, validate, validationRequest])

  const updateConfig = useCallback((text: string) => {
    userEdited.current = true
    setConfigText(text)
  }, [])

  function applyEdit(edits: TextEdit[], focusPath?: Array<string | number>, complete = false) {
    setPendingEdit({ nonce: Date.now() + Math.random(), edits, focusPath, complete })
  }

  function chooseSplit(split: Split) {
    const binding = bindSplit(configText, { split, version: split.version })
    if (binding.replacesFederated) {
      setPendingBinding({ kind: "split", split })
      return
    }
    applyEdit(binding.edits)
  }

  function chooseFederatedSplit(split: FederatedSplit) {
    const binding = bindFederatedSplit(configText, split.id)
    if (binding.replacesFederated) {
      setPendingBinding({ kind: "federatedSplit", split })
      return
    }
    applyEdit(binding.edits)
  }

  function chooseCheckpoint(bundle: CheckpointBundle) {
    applyEdit(bindCheckpoint(configText, bundle.id))
  }

  function onAction(action: NonNullable<CompletionOption["action"]>) {
    if (action.kind === "bindSplit") chooseSplit(action.split)
    else if (action.kind === "bindFederatedSplit") chooseFederatedSplit(action.split)
    else chooseCheckpoint(action.checkpoint)
  }

  function confirmPendingBinding() {
    if (!pendingBinding) return
    if (pendingBinding.kind === "split") {
      applyEdit(
        bindSplit(configText, { split: pendingBinding.split, version: pendingBinding.split.version }).edits,
      )
    } else {
      applyEdit(bindFederatedSplit(configText, pendingBinding.split.id).edits)
    }
    setPendingBinding(null)
  }

  function requestAsset(kind: "checkpoint" | "federatedSplit") {
    setAssetRequests((current) => (current[kind] ? current : { ...current, [kind]: true }))
  }

  function revealDiagnostic(position: number) {
    setReveal({ nonce: Date.now() + Math.random(), position })
  }

  function revealFirstProblem() {
    if (diagnostics.length > 0) {
      revealDiagnostic(diagnostics[0].from)
      return
    }
    if (validation && limitationTargets(validation.limitations).length > 0) {
      const target = limitationTargets(validation.limitations)[0]
      setReveal({ nonce: Date.now() + Math.random(), path: limitationPath(target) })
      return
    }
    const path = !envelope.taskType
      ? ["task", "type"]
      : !envelope.name.trim()
        ? ["batteryland", "name"]
        : !envelope.split
          ? ["batteryland", "split"]
          : ["batteryland"]
    setReveal({ nonce: Date.now() + Math.random(), path })
  }

  function requestTaskCompletion() {
    setReveal({ nonce: Date.now() + Math.random(), path: ["task", "type"], completion: true })
  }

  function jumpToPath(path: Array<string | number>, completion = false) {
    setReveal({ nonce: Date.now() + Math.random(), path, completion })
  }

  function jumpToPosition(position: number) {
    setReveal({ nonce: Date.now() + Math.random(), position })
  }

  const saveBlocked = templatePending
    ? "模板实验正在加载"
    : templateError
      ? "模板实验暂不可用"
      : !declarationsReady
        ? "训练声明尚未就绪"
        : !envelope.taskType
          ? "请先选择任务类型"
          : !envelope.name.trim()
            ? "请在 batteryland.name 填写实验名称"
            : !envelope.split && !envelope.federatedSplit
              ? "请先选择数据划分"
              : envelope.split && envelope.split.version === null
                ? "请补全 batteryland.split.version"
                : !validation
                  ? "配置需先通过服务端校验"
                  : !validation.valid
                    ? "配置未通过服务端校验"
                    : undefined

  function bodyFor(result: Validation) {
    const base = {
      name: envelope.name,
      config_text: configText,
      split_text: result.split_text,
      receipt: result.receipt,
      checkpoint_id: envelope.checkpoint || null,
    }
    return envelope.federatedSplit
      ? { ...base, federated_split_id: envelope.federatedSplit }
      : {
          ...base,
          split_id: envelope.split?.id,
          split_version: envelope.split?.version ?? 0,
        }
  }

  async function writeDraft(result: Validation): Promise<Experiment> {
    if (!envelope.name.trim()) throw new Error("请在 batteryland.name 填写实验名称")
    if (!envelope.federatedSplit && !envelope.split) throw new Error("请在 YAML 中选择数据划分")
    if (!result.valid) throw new Error("请先通过配置校验")
    const body = bodyFor(result)
    const saved = savedDraft.current
    if (saved) return api.updateExperiment(saved.id, { ...body, expected_revision: saved.revision })
    if (editId && existingQuery.data) {
      return api.updateExperiment(editId, { ...body, expected_revision: existingQuery.data.revision })
    }
    return api.saveExperiment(body)
  }

  const save = useMutation({
    mutationFn: async () => {
      if (!validation?.valid) throw new Error("请先通过配置校验")
      const experiment = await writeDraft(validation)
      savedDraft.current = experiment
      return experiment
    },
    onSuccess: (experiment: Experiment) => {
      allowLeave.current = true
      void invalidateQueries(client, qk.experimentsPrefix())
      navigate(`/experiments/${experiment.id}`)
    },
  })

  const dirty = configText !== draftBaseline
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

  async function chooseImport(file: File) {
    setImportError(null)
    setImportPreview(null)
    try {
      const text = await file.text()
      const parsedImport = parseYamlDocument(text)
      if (parsedImport.error) throw parsedImport.error
      const importedEnvelope = readEnvelope(text)
      setImportPreview({
        fileName: file.name,
        text,
        name: importedEnvelope.name,
        split: importedEnvelope.split
          ? `${importedEnvelope.split.id} · v${importedEnvelope.split.version}`
          : importedEnvelope.federatedSplit
            ? `联邦：${importedEnvelope.federatedSplit}`
            : "未设置数据划分",
        checkpoint: importedEnvelope.checkpoint,
        taskType: importedEnvelope.taskType,
      })
    } catch (error) {
      setImportError(error instanceof Error ? error : new Error(String(error)))
    }
  }

  function applyImport() {
    if (!importPreview) return
    setConfigText(importPreview.text)
    setImportPreview(null)
  }

  const validatingCurrent = validate.isPending && validate.variables?.fingerprint === fingerprint
  const failedCurrent = validate.isError && validate.variables?.fingerprint === fingerprint
  const localErrors = diagnostics.filter((item) => item.severity === "error").length
  const serverLabel = templatePending
    ? "读取模板…"
    : templateError
      ? "模板实验不可用"
      : declarationsPending
        ? "读取训练声明…"
        : declarationsError
          ? "训练声明不可用"
          : validatingCurrent
            ? "校验中"
            : failedCurrent
              ? "校验失败"
              : validation
                ? validation.valid
                  ? "服务端校验通过"
                  : "未通过校验"
                : staleValidation
                  ? "校验已过期"
                  : !envelope.taskType
                    ? "待补充"
                    : "待校验"
  const serverTone =
    declarationsError || failedCurrent || (validation && !validation.valid)
      ? "error"
      : validation?.valid
        ? "success"
        : "warning"
  const localLabel = diagnostics.length ? `本地检查 ${diagnostics.length} 项` : "本地检查正常"
  const localTone = localErrors > 0 ? "error" : declarationsReady ? "success" : "warning"
  const saveReason = saveBlocked ?? (validate.isPending ? "配置需先通过服务端校验" : undefined)
  const saveFailure = save.isError
    ? `保存失败：${save.error instanceof Error ? save.error.message : String(save.error)}`
    : null
  const saveHint =
    saveFailure ??
    (saveReason
      ? `保存不可用：${saveReason}`
      : localErrors > 0
        ? "服务端校验通过；本地检查仍有提示"
        : "配置有效 · 当前 YAML 可保存")
  const localSummary = diagnostics.length ? `本地检查 ${diagnostics.length} 项` : "本地检查正常"

  return {
    editId,
    templateId,
    queries: {
      configSchemaQuery,
      tasksQuery,
      componentsQuery,
      splitsQuery,
      resourcesQuery,
      existingQuery,
      templateQuery,
      federatedQuery,
      checkpointsQuery,
    },
    retryDeclarations: () => {
      void configSchemaQuery.refetch()
      void tasksQuery.refetch()
      void componentsQuery.refetch()
    },
    declarationsPending,
    declarationsError,
    declarationsReady,
    templatePending,
    templateError,
    retryTemplate: () => {
      void templateQuery.refetch()
    },
    tasks,
    components,
    componentSchemas,
    splits: splitOptions,
    federatedSplits: federatedOptions,
    checkpoints,
    devices,
    configText,
    updateConfig,
    documentReady,
    initialFocusPath: editId || templateId ? undefined : (["task", "type"] as Array<string | number>),
    initialComplete: !editId && !templateId,
    readOnly: !declarationsReady,
    diagnostics,
    localErrors,
    envelope,
    schema,
    validation,
    staleValidation,
    validate,
    validateCurrent: () => {
      if (!validateBlocked) validate.mutate(validationRequest)
    },
    validateBlocked,
    save,
    saveBlocked,
    saveHint,
    localSummary,
    serverLabel,
    serverTone,
    localLabel,
    localTone,
    validatingCurrent,
    busy: validate.isPending || save.isPending,
    pendingEdit,
    onEditApplied: (nonce: number) => {
      setPendingEdit((current) => (current?.nonce === nonce ? null : current))
    },
    pendingBinding,
    confirmPendingBinding,
    cancelPendingBinding: () => setPendingBinding(null),
    onAction,
    requestAsset,
    onContextChange: (context: { path: Array<string | number> }) => {
      setCursorPath((current) =>
        current.length === context.path.length && current.every((part, index) => part === context.path[index])
          ? current
          : context.path,
      )
    },
    reveal,
    revealDiagnostic,
    revealFirstProblem,
    requestTaskCompletion,
    jumpToPath,
    jumpToPosition,
    dirty,
    blocker,
    guardOpen,
    setGuardOpen,
    allowLeave,
    importPreview,
    importError,
    chooseImport,
    applyImport,
    setImportPreview,
    dirtyBaseline: draftBaseline,
  }
}

export type EditorController = ReturnType<typeof useExperimentEditor>
