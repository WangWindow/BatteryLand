import { AlertIcon, CheckIcon, FileIcon, UploadIcon } from "@primer/octicons-react"
import { Button, FormControl, Select, TextInput } from "@primer/react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { api } from "../api/client"
import type { Experiment, Schema, Split, Validation } from "../api/types"
import { CodeEditor } from "../components/code-editor"
import { ErrorNotice, Loading, PageHeader } from "../components/common"
import { ConfigEditor } from "../components/config-editor"
import { parseYamlDocument, serializeYaml, setDatasetInDocument } from "../lib/config-document"
import { initialConfig } from "../lib/initial-config"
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

const limitationLabels: Record<string, string> = {
  checkpoint_task_not_supported: "微调/评估任务当前只支持保存草稿，提交运行会被后端拒绝。",
  custom_split_requires_batterylife_adapter: "当前数据集需要 BatteryLife 自定义数据工厂。",
  empty_training_partition: "训练、验证或测试分组不能为空。",
  source_files_missing_or_unreadable: "数据集中的电池文件缺失或不可读。",
  ambiguous_member_file_names: "数据集存在同名文件，无法确定唯一来源。",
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

  const [name, setName] = useState("")
  const [splitId, setSplitId] = useState(routeState?.splitId ?? params.get("split") ?? "")
  const [configText, setConfigText] = useState("")
  const [showYaml, setShowYaml] = useState(false)
  const [validationState, setValidationState] = useState<ValidationState | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<unknown>(null)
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
    const key = editId ? `edit:${editId}` : "new"
    if (initialized.current === key) return
    if (editId) {
      if (!existingQuery.data) return
      setName(existingQuery.data.name)
      setSplitId(existingQuery.data.split_id ?? "")
      setConfigText(existingQuery.data.config_text)
      initialized.current = key
      return
    }
    if (!selectedSplit) return
    setName((current) => current || `${selectedSplit.name} 实验`)
    setConfigText((current) => current || initialConfig(components, selectedSplit.name))
    initialized.current = key
  }, [components, editId, existingQuery.data, selectedSplit])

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
  const validationHint = validation
    ? "已校验，可保存草稿"
    : validationState
      ? "配置已变更，请重新校验"
      : "保存前需要校验"

  return (
    <>
      <PageHeader
        title={editId ? "编辑实验配置" : "新建实验"}
        description="配置经 DeepPlatform 校验后保存为草稿。"
        actions={<Button onClick={() => navigate(-1)}>返回</Button>}
      />
      <ErrorNotice error={existingQuery.error} />
      {editId && existingQuery.isPending ? (
        <Loading />
      ) : (
        <div className="experiment-editor">
          <section className="editor-toolbar">
            <FormControl required>
              <FormControl.Label>实验名称</FormControl.Label>
              <TextInput
                block
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：CALCE 模型对比"
              />
            </FormControl>
            <FormControl required>
              <FormControl.Label>数据集</FormControl.Label>
              <Select
                disabled={splitsQuery.isPending}
                value={splitId}
                onChange={(event) => changeSplit(event.target.value)}
              >
                <Select.Option value="">选择已保存的数据集</Select.Option>
                {splitOptions.map((item) => (
                  <Select.Option key={item.id} value={item.id}>
                    {item.name} · v{item.version} ·{" "}
                    {Object.values(item.counts ?? {})
                      .reduce((sum, value) => sum + value, 0)
                      .toLocaleString()}{" "}
                    个电池
                    {!item.execution_ready ? " · 未就绪" : ""}
                  </Select.Option>
                ))}
              </Select>
            </FormControl>
            {splitsQuery.error && (
              <div className="notice error" role="status">
                数据集列表加载失败。
                <Button size="small" onClick={() => splitsQuery.refetch()}>
                  重试
                </Button>
              </div>
            )}
            {splitFallback.error && (
              <div className="notice error" role="status">
                当前数据集读取失败。
                <Button size="small" onClick={() => splitFallback.refetch()}>
                  重试
                </Button>
              </div>
            )}
            {selectedSplit && !selectedSplit.execution_ready && (
              <div className="notice error" role="status">
                该数据集尚未就绪，不能用于新实验。请先修正数据集划分。
              </div>
            )}
            {!runnableSplits.length && splitsQuery.isSuccess && (
              <div className="notice">
                需要先保存一个可运行的数据集。
                <Button as={Link} to="/data?view=datasets&create=1" size="small">
                  前往创建
                </Button>
              </div>
            )}
          </section>

          <div className="editor-section-heading">
            <div>
              <h2>训练配置</h2>
              <p className="subtle">配置按当前 YAML 结构展示；未展示字段会原样保留。</p>
            </div>
            <div className="actions">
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
              <Button leadingVisual={UploadIcon} onClick={() => fileRef.current?.click()}>
                导入 YAML
              </Button>
              <Button
                leadingVisual={FileIcon}
                aria-pressed={showYaml}
                disabled={Boolean(yamlError) && !showYaml}
                onClick={() => setShowYaml((value) => !value)}
              >
                {yamlError && !showYaml ? "修复 YAML" : showYaml ? "属性编辑" : "查看 YAML"}
              </Button>
            </div>
          </div>

          {componentsQuery.error && (
            <div className="notice" role="status">
              组件目录暂不可用；当前配置仍可查看和编辑。
              <Button size="small" onClick={() => componentsQuery.refetch()}>
                重试
              </Button>
            </div>
          )}
          {importPreview && (
            <div className="notice" role="status">
              导入 {importPreview.name}？将保留 YAML 原文。
              <Button size="small" onClick={applyImport}>
                应用
              </Button>
              <Button size="small" onClick={() => setImportPreview(null)}>
                取消
              </Button>
            </div>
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
            <div className="empty">
              <p>选择数据集或导入 YAML 后开始配置。</p>
            </div>
          )}
          {yamlError && <ErrorNotice error={yamlError} />}
          {validation && (
            <div className={`validation-result ${validationLimited ? "is-limited" : "is-valid"}`}>
              <div className="validation-title">
                {validationLimited ? <AlertIcon /> : <CheckIcon />}
                <strong>{validationTitle}</strong>
              </div>
              {validation.limitations.length > 0 ? (
                <div className="validation-facts">
                  <ul>
                    {validation.limitations.map((item) => (
                      <li key={item}>{limitationLabels[item] ?? item.replaceAll("_", " ")}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                validationLimited && (
                  <p className="validation-facts">当前任务或数据集尚不可运行，可保存为草稿。</p>
                )
              )}
            </div>
          )}
          <footer className="bottom-actions">
            <div className="subtle">{validationHint}</div>
            <div className="actions">
              <Button
                loading={validate.isPending}
                disabled={
                  !name.trim() ||
                  !splitId ||
                  !configText ||
                  Boolean(yamlError) ||
                  !selectedSplit ||
                  selectedSplit.execution_ready === false ||
                  validate.isPending ||
                  save.isPending
                }
                onClick={() =>
                  validate.mutate({
                    configText,
                    splitId,
                    version: selectedSplit?.version ?? 0,
                    fingerprint,
                  })
                }
              >
                校验配置
              </Button>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={!validation?.valid || !name.trim() || save.isPending}
                onClick={() => save.mutate()}
              >
                {editId ? "保存修改" : "保存实验"}
              </Button>
            </div>
          </footer>
          <ErrorNotice error={validate.error ?? save.error} />
        </div>
      )}
    </>
  )
}
