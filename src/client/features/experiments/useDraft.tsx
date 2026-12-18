import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { App, Button, Modal } from "antd"
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { parseConfig } from "../../../contracts/compute/config"
import { aggregation, clientLabel, isFederated } from "../../../contracts/compute/federation"
import { isTransfer, methodName, transferRunCount, transferSeeds } from "../../../contracts/compute/transfer"
import { extensionDigests } from "../../../contracts/http/components"
import { deviceName } from "../../../contracts/http/devices"
import type { Experiment, ExperimentConfig, Partition } from "../../../contracts/http/experiments"
import { evaluationLabel, evaluationRole, isEvaluation } from "../../../contracts/http/experiments"
import { needsScale } from "../../../contracts/http/weights"
import { useEnvironmentCheck } from "../../ui/EnvironmentNotice"
import { useRemoval } from "../../ui/ResourceActions"
import { registryQuery } from "../components/queries"
import { sourcesQuery } from "../transfer/queries"
import { bindSplit, changeConfig, chooseType, createFrom, documentFor, type Local, renameDocument } from "./document"
import { archive, type ExperimentGroup, type ExperimentRequest, partitionsQuery, save, submit } from "./queries"

export function useDraft(
  list: Experiment[],
  start: ExperimentRequest | undefined,
  onGroup: (group: ExperimentGroup) => void,
  onConsume: () => void,
  onRun: (id: string) => void,
) {
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const remove = useRemoval()
  const [local, setLocal] = useState<Local>()
  const [nextDraft, setNextDraft] = useState<{ draft?: Local; group?: ExperimentGroup }>()
  const [mode, setMode] = useState<"YAML" | "差异">("YAML")
  const [session, setSession] = useState(0)
  const registry = useQuery(registryQuery)
  const library = useQuery(partitionsQuery())
  const parts = library.data ?? []
  const yaml = local?.yaml ?? ""
  const parsed = useMemo(
    () => parseConfig(yaml, (id) => library.data?.find((p) => p.id === id), registry.data),
    [yaml, library.data, registry.data],
  )
  const item = local && { ...local, name: parsed.name ?? local.name }
  const saved = item?.saved
  const converted = !!item?.converted
  const archived = !!saved?.archived
  const config = parsed.config
  const pins = extensionDigests(config?.extensions)
  const componentPins = JSON.stringify(pins)
  const updated = !!saved && !!config && !!registry.data && saved.componentPins !== componentPins
  const dirty = !!item && (saved?.name !== item.name || (item.converted ?? saved?.yaml) !== item.yaml)
  const needsSave = dirty || updated || converted
  const old = !!saved && !list.some((current) => current.id === saved.id && current.revision === saved.revision)
  const processed = useRef<ExperimentRequest>(undefined)

  const reset = (draft?: Local, group?: ExperimentGroup) => {
    setLocal(draft && !draft.converted ? documentFor(draft, parts) : draft)
    if (group) onGroup(group)
    setMode("YAML")
    setSession((previous) => previous + 1)
  }
  const switchTo = (draft?: Local, group?: ExperimentGroup) => {
    if (!dirty) return reset(draft, group)
    setNextDraft({ draft, group })
  }
  const accept = useEffectEvent((next: ExperimentRequest) => {
    if ("group" in next) switchTo(undefined, next.group)
    else if ("experiment" in next) {
      const e = next.experiment
      if (e.id !== saved?.id) switchTo({ saved: e, name: e.name, yaml: e.yaml }, e.archived ? "archived" : "all")
    } else switchTo(createFrom(next, parts))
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
  const edit = (patch: Partial<ExperimentConfig>) => revise(() => changeConfig(yaml, patch, parts))
  const chooseSplit = (part: Partition) => revise(() => bindSplit(yaml, part))

  const persist = async (copy: boolean) => {
    if (!item || !registry.data || parsed.problems.length) throw new Error("请先修正实验配置。")
    if (!needsSave && !copy && saved) return saved
    const name = copy ? `${item.name.slice(0, 75)} · 副本` : item.name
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
      return submit(latest.id, { trusted: true, key, revision: latest.revision })
    },
    onSuccess: (submitted) => {
      void client.invalidateQueries({ queryKey: ["runs"] })
      void invalidate()
      void client.invalidateQueries({ queryKey: ["logs"] })
      onRun(submitted.id)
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
      if (item) reset(undefined, "all")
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
        await invalidate()
      },
    })
  const canSave = !!registry.data && !!item?.name.trim() && !parsed.problems.length && !saved?.archived && !old
  const check = useEnvironmentCheck()
  const busy = saveDraft.isPending || run.isPending || toggleArchive.isPending || check.isPending
  useEffect(() => {
    if (!library.isPending && !busy && !nextDraft && start && start !== processed.current) {
      processed.current = start
      accept(start)
    }
  }, [busy, library.isPending, nextDraft, start])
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
      {!canSave && <p>请先修正配置、填写名称或解决修订冲突，再保存当前修改。</p>}
    </Modal>
  )

  async function confirm(part: Partition, clients: Partition[]) {
    if (!item || !config || !canSave || busy) return
    const purpose = config.model === "ONNX" ? "inference" : "training"
    const runtime = await check.mutateAsync({ purpose, extra: isFederated(config) ? "federation" : undefined })
    if (!runtime) return
    const key = crypto.randomUUID()
    const federation = isFederated(config) ? config : undefined
    const transfer = isTransfer(config) ? config : undefined
    const source = transfer && client.getQueryData(sourcesQuery.queryKey)?.find((m) => m.id === transfer.source_run_id)
    modal.confirm({
      title: federation
        ? "确认所有客户端数据并提交模拟？"
        : transfer
          ? "确认目标域数据与整组迁移对照？"
          : isEvaluation(config)
            ? "确认模型和评估范围？"
            : "确认数据来源并提交训练？",
      width: 510,
      content: (
        <>
          <p>
            {item.name} · {config.model} · {deviceName(config.device)} · {runtime.name}
          </p>
          {(federation ? clients : [part]).map((p, i) => (
            <p key={p.id}>
              {federation && `${clientLabel(federation, i)} · `}
              {p.dataset} D{p.version} / S{p.split}
              {!isEvaluation(config) && ` · 训练 ${p.counts.train} · 验证 ${p.counts.validation}`} ·{" "}
              {evaluationLabel(config)} {p.counts[evaluationRole(config)]}
              {!!p.unlabelled && `（其中 ${p.unlabelled} 块无有效标签）`}
            </p>
          ))}
          <p>
            前 {config.early_cycles} 条循环记录，每圈 {config.points_per_cycle} 点
            {federation
              ? `，${aggregation(federation)} 聚合 ${federation.epochs} 轮，每个客户端每次训练 ${federation.local_epochs} 轮。只在本机模拟，未启用隐私保护。`
              : isEvaluation(config)
                ? `，只评估${evaluationLabel(config)}组。`
                : `，训练 ${config.epochs} 轮。`}
          </p>
          {transfer && (
            <p>
              目标训练样本数为 {transfer.target_train_sizes.join("、")} 块，种子为 {transferSeeds(transfer).join("、")}
              。将运行
              {transfer.transfer_strategies.map((s) => methodName[s]).join("、")}，
              {needsScale(source)
                ? "另含各组从头训练。将用目标训练组估计标签缩放，跳过源模型直接预测"
                : "另含源模型直接预测与各组从头训练"}
              ，共 {transferRunCount(transfer, source)} 次。
            </p>
          )}
          {Object.keys(pins).length > 0 && (
            <p>
              本次计算将以服务器账户的权限执行上传的 Python 源码，未经隔离。请先核对并确认信任以下版本。
              <br />
              {Object.entries(pins).map(([name, digest]) => (
                <code key={name}>
                  {name} · {digest.slice(0, 12)}
                  <br />
                </code>
              ))}
            </p>
          )}
          <p className="fine-print">
            将只读解析参与计算的 PKL，请确认文件{isEvaluation(config) ? "和模型" : ""}
            来源可信。计算使用“环境”中为该功能选择的解释器。关闭浏览器不会停止任务。
          </p>
        </>
      ),
      okText: needsSave ? "保存并运行" : "提交运行",
      cancelText: "取消",
      onOk: () => run.mutateAsync(key),
    })
  }
  return {
    item,
    saved,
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
    chooseType: (path: string, type: string) => revise(() => chooseType(yaml, path, type)),
    converted,
    canSave,
    busy,
    pendingSwitch,
    switchTo,
    duplicate: (e: Experiment) =>
      switchTo(documentFor({ name: `${e.name.slice(0, 75)} · 副本`, yaml: e.yaml }, parts, true)),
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
