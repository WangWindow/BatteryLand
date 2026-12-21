import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { App, Button, Modal } from "antd"
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { parseConfig } from "../../../contracts/compute/config"
import { isFederated } from "../../../contracts/compute/federation"
import { isTransfer, transferRunCount } from "../../../contracts/compute/transfer"
import { extensionDigests, samePins } from "../../../contracts/http/components"
import {
  type Experiment,
  type ExperimentConfig,
  experimentTask,
  type Partition,
} from "../../../contracts/http/experiments"
import { useServiceChanged } from "../../api/query"
import { saveCopy } from "../../editor/documents"
import { useEnvironmentCheck } from "../../ui/EnvironmentNotice"
import { copyName, downloadPrefix, suggestedName } from "../../ui/format"
import { useRemoval } from "../../ui/ResourceActions"
import { registryQuery } from "../components/queries"
import {
  bindSplit,
  changeConfig,
  chooseType,
  createFrom,
  documentFor,
  type Local,
  removeTrainingLimit,
  renameDocument,
} from "./document"
import {
  archive,
  type ExperimentGroup,
  type ExperimentRequest,
  type ExperimentStart,
  partitionsQuery,
  save,
  submit,
  validateExperiment,
} from "./queries"
import { RunConfirmation, submissionTitle } from "./RunConfirmation"
import { emptyReferences, referencesQuery } from "./references"
import { disableEarlyStop } from "./yaml"

const defaultList = { task: "", filter: "all", search: "", page: 1 }

export function useDraft(
  list: Experiment[],
  start: ExperimentRequest | undefined,
  onGroup: (group: ExperimentGroup) => void,
  onConsume: () => void,
  onSelect: (id: string) => void,
  federation = false,
) {
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const changed = useServiceChanged()
  const remove = useRemoval()
  const [listView, setListView] = useState(defaultList)
  const [local, setLocal] = useState<Local>()
  const [nextDraft, setNextDraft] = useState<{ draft?: Local; group?: ExperimentGroup }>()
  const [mode, setMode] = useState<"YAML" | "差异">("YAML")
  const [session, setSession] = useState(0)
  const registry = useQuery(registryQuery)
  const library = useQuery(partitionsQuery())
  const refs = useQuery(referencesQuery)
  const names = refs.data ?? emptyReferences
  const parts = library.data ?? []
  const saved = local?.saved
  const current = saved && list.find((e) => e.id === saved.id)
  const selected = saved?.id ?? ""
  useEffect(() => onSelect(selected), [onSelect, selected])
  const yaml = saved?.runId ? "" : (local?.yaml ?? "")
  const parsed = useMemo(() => {
    const result = parseConfig(yaml, (binding) => library.data?.find((p) => p.binding === binding), registry.data)
    if (result.config && isFederated(result.config) !== federation)
      result.problems.push({
        line: 1,
        column: 1,
        message: federation ? "联邦方案需要 mate.federation。" : "请在“联邦学习”中打开联邦方案。",
      })
    return result
  }, [yaml, library.data, registry.data, federation])
  const name = parsed.name ?? local?.name ?? ""
  const dirty = !!local && !saved?.runId && (saved?.name !== name || (local.converted ?? saved?.yaml) !== local.yaml)
  const result = current?.runId && !dirty ? current : saved?.runId ? saved : undefined
  const item = !result && local ? { ...local, name } : undefined
  const converted = !!item?.converted
  const archived = !!saved?.archived
  const config = result ? undefined : parsed.config
  const pins = extensionDigests(config?.extensions)
  const componentPins = JSON.stringify(pins)
  const updated = !!saved && !!config && !!registry.data && !samePins(saved.componentPins, pins)
  const needsSave = dirty || updated || converted
  const old = !!saved && (current?.revision !== saved.revision || !!current?.runId)
  const processed = useRef<ExperimentRequest>(undefined)

  const reset = (draft?: Local, group?: ExperimentGroup) => {
    if (draft && (!draft.saved || refs.isStale)) void refs.refetch()
    let next = draft && !draft.saved?.runId && !draft.converted ? documentFor(draft, parts) : draft
    if (next && !next.saved) {
      const name = suggestedName(next.name, list)
      if (name !== next.name) next = documentFor({ ...next, name }, parts, true)
      next = { ...next, yaml: names.resolve(next.yaml) }
    }
    setLocal(next)
    if (group) {
      if (!draft?.saved) setListView(defaultList)
      onGroup(group)
    }
    setMode("YAML")
    setSession((previous) => previous + 1)
  }
  const switchTo = (draft?: Local, group?: ExperimentGroup) => {
    if (!dirty) return reset(draft, group)
    setNextDraft({ draft, group })
  }
  function open(experiment: Experiment, taskId?: string, group?: ExperimentGroup) {
    switchTo({ saved: experiment, name: experiment.name, yaml: experiment.yaml, taskId }, group)
  }
  const create = (start: ExperimentStart) => switchTo(createFrom(start, parts), "all")
  const accept = useEffectEvent((next: ExperimentRequest) => {
    if ("group" in next) switchTo(undefined, next.group)
    else if ("experiment" in next || "resume" in next) {
      const e = "resume" in next ? list.find((e) => e.id === next.resume) : next.experiment
      if (e && (e.id !== saved?.id || e.runId))
        open(e, "taskId" in next ? next.taskId : undefined, e.archived ? "archived" : "all")
    } else create(next)
    onConsume()
  })
  useEffect(() => {
    if (!dirty) return
    const prevent = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty])

  const invalidate = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["experiments"] }),
      client.invalidateQueries({ queryKey: ["dataset"] }),
      client.invalidateQueries({ queryKey: ["components"] }),
      client.invalidateQueries({ queryKey: ["logs"] }),
    ])
  const update = (patch: Partial<Local>) => item && setLocal({ ...item, ...patch })
  function revise(apply: () => string) {
    try {
      update({ yaml: apply() })
    } catch (error) {
      message.error((error as Error).message)
    }
  }
  const edit = (patch: Partial<ExperimentConfig>) => revise(() => changeConfig(yaml, patch, registry.data))
  const chooseSplit = (part: Partition) => revise(() => bindSplit(yaml, part))

  async function exportYaml() {
    const document = result ?? item
    if (!document) return
    const createdAt = result?.submittedAt ?? (!dirty && saved ? saved.updatedAt : Date.now())
    const prefix = downloadPrefix({ name: document.name, createdAt })
    try {
      message.success(await saveCopy(`${prefix}.yaml`, names.display(document.yaml)))
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        message.error("无法导出配置，请检查本机目录。")
    }
  }

  const persist = async (copy: boolean) => {
    if (!item || !registry.data || parsed.problems.length) throw new Error("请先修正实验配置。")
    if (!needsSave && !copy && saved) return saved
    const name = copy ? copyName(item.name, list) : item.name
    const latest = await save(
      {
        name,
        yaml: copy ? renameDocument(yaml, name) : yaml,
        componentPins,
        revision: copy ? undefined : saved?.revision,
      },
      copy ? undefined : saved?.id,
    )
    setLocal({ saved: latest, name: latest.name, yaml: latest.yaml })
    if (saved && experimentTask(saved) !== experimentTask(latest))
      setListView((view) => (view.task ? { ...view, task: experimentTask(latest), page: 1 } : view))
    if (mode === "差异") setMode("YAML")
    await invalidate()
    return latest
  }
  // Toast handles are thenable. Returning one would stall the mutation until it disappears.
  const saveDraft = useMutation({
    mutationFn: persist,
    onSuccess: (result) => void message.success(`已保存 ${result.name} · 修订 ${result.revision}`),
    onError: (error) => {
      message.error(error.message)
      void invalidate()
    },
  })
  const run = useMutation({
    mutationFn: async (key: string) => {
      const latest = await persist(false)
      const submitted = await submit(latest.id, { trusted: true, key, revision: latest.revision })
      const tasks = isTransfer(submitted.config) ? transferRunCount(submitted.config) : 1
      return {
        ...latest,
        runId: submitted.id,
        state: submitted.state,
        runs: tasks,
        planned: tasks,
        running: submitted.finishedAt ? 0 : tasks,
        submittedAt: submitted.createdAt,
      }
    },
    onSuccess: (submitted) => {
      reset({ saved: submitted, name: submitted.name, yaml: submitted.yaml })
      void client.invalidateQueries({ queryKey: ["runs"] })
      void invalidate()
    },
    onError: (error) => {
      message.error(error.message)
      void invalidate()
    },
  })
  const toggleArchive = useMutation({
    mutationFn: archive,
    onSuccess: async (result) => {
      await invalidate()
      if (result.id === saved?.id) {
        setLocal((current) => (current?.saved?.id === result.id ? { ...current, saved: result } : current))
        setListView(defaultList)
        onGroup(result.archived ? "archived" : "all")
      }
      message.success(result.archived ? "实验已归档，可在归档列表还原" : "实验已还原")
    },
    onError: (error) => void message.error(error.message),
  })
  const removeDraft = (experiment: Experiment) =>
    remove({
      label: "实验",
      path: `experiments/${experiment.id}`,
      revision: experiment.revision,
      onRemoved: async () => {
        if (experiment.id === saved?.id) reset()
        await Promise.all([
          invalidate(),
          ...["runs", "weights", "transfer", "activity", "series", "models"].map((key) =>
            client.invalidateQueries({ queryKey: [key] }),
          ),
        ])
      },
    })
  const canSave =
    !changed && !!registry.data && !!item?.name.trim() && !parsed.problems.length && !saved?.archived && !old
  const check = useEnvironmentCheck()
  const preview = useMutation({
    mutationFn: validateExperiment,
    onError: (error) => void message.error(error.message),
  })
  const busy = saveDraft.isPending || run.isPending || toggleArchive.isPending || check.isPending || preview.isPending
  useEffect(() => {
    if (
      start &&
      !refs.isPending &&
      (!library.isPending || ("experiment" in start && start.experiment.runId)) &&
      !busy &&
      !nextDraft &&
      start !== processed.current
    ) {
      processed.current = start
      accept(start)
    }
  }, [busy, library.isPending, refs.isPending, nextDraft, start])
  const switchNow = () => {
    if (!nextDraft) return
    reset(nextDraft.draft, nextDraft.group)
    setNextDraft(undefined)
  }
  const cancelSwitch = () => {
    if (!busy) setNextDraft(undefined)
  }
  const reloadSaved = !!saved && nextDraft?.draft?.saved?.id === saved.id
  const pendingSwitch = nextDraft && (
    <Modal
      open
      onCancel={cancelSwitch}
      closable={!busy}
      keyboard={!busy}
      title="当前实验有未保存的修改"
      footer={
        <>
          <Button disabled={busy} onClick={cancelSwitch}>
            继续编辑
          </Button>
          <Button danger disabled={busy} onClick={switchNow}>
            放弃并切换
          </Button>
          {canSave && !reloadSaved && (
            <Button
              type="primary"
              loading={saveDraft.isPending}
              onClick={() => saveDraft.mutate(false, { onSuccess: switchNow })}
            >
              保存并切换
            </Button>
          )}
        </>
      }
    >
      <p>“{item?.name || "未命名实验"}” 的当前修改尚未保存。已提交的运行会继续。</p>
      {reloadSaved && <p>载入已有修订会替换当前草稿。如需保留修改，请先返回编辑并保存。</p>}
      {changed && <Button onClick={() => void exportYaml()}>导出 YAML</Button>}
      {!changed && !canSave && <p>请先修正配置、填写名称或解决修订冲突，再保存当前修改。</p>}
    </Modal>
  )

  async function confirm(partition: Partition) {
    if (!item || !config || !canSave || busy) return
    const summary = await preview
      .mutateAsync(JSON.stringify({ name: item.name, yaml, componentPins }))
      .catch(() => undefined)
    if (!summary) return
    const runtime = await check.mutateAsync({ purpose: "training", device: config.device })
    if (!runtime) return
    const key = crypto.randomUUID()
    modal.confirm({
      title: submissionTitle(config),
      width: 510,
      content: (
        <RunConfirmation
          config={config}
          name={item.name}
          environment={runtime.name}
          partition={partition}
          summary={summary}
          pins={pins}
        />
      ),
      okText: needsSave ? "保存并运行" : "提交运行",
      cancelText: "取消",
      onOk: () => run.mutateAsync(key),
    })
  }
  return {
    federation,
    result,
    listView,
    setListView,
    taskId: local?.taskId,
    exportYaml,
    names,
    references: refs,
    open,
    create,
    rename: (name: string) => revise(() => renameDocument(yaml, name.trim())),
    item,
    saved: current && current.revision === saved?.revision ? current : saved,
    config,
    dirty,
    needsSave,
    componentPins,
    old,
    registry,
    updated,
    problems: parsed.problems,
    notes: parsed.notes,
    chooseSplit,
    disableEarlyStop: () => revise(() => disableEarlyStop(yaml)),
    removeTrainingLimit: () => revise(() => removeTrainingLimit(yaml)),
    chooseType: (path: string, type: string) => revise(() => chooseType(yaml, path, type)),
    converted,
    canSave,
    changed,
    busy,
    pendingSwitch,
    switchTo,
    duplicate: (e: Pick<Experiment, "name" | "yaml">) =>
      switchTo(documentFor({ name: copyName(e.name, list), yaml: e.yaml }, parts, true), "all"),
    update,
    edit,
    confirm,
    saveDraft,
    toggleArchive,
    removeDraft,
    mode,
    setMode,
    session,
    archived,
  }
}
