import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, ConfigProvider, Input, Spin } from "antd"
import { CopyPlus, Download, FilePenLine, FlaskConical, RotateCcw, Save } from "lucide-react"
import { useEffect, useState } from "react"
import {
  type DatasetDetail,
  type DatasetMember,
  defaultParameters,
  inferenceParameters,
  type SavedVersion,
  type SaveSplit,
  type SplitParameters,
  type SplitVersion,
  splitUsage,
} from "../../../contracts/http/datasets"
import { request } from "../../api/http"
import { copyName } from "../../ui/format"
import { referencesQuery } from "../experiments/references"
import { ImportSplit } from "./ImportSplit"
import { ManageResource } from "./ManageResource"
import { MemberTable } from "./MemberTable"
import { exportSplit } from "./manifests"
import { PartitionSettings, validRatios } from "./PartitionSettings"
import { previewQuery, refreshVersions, splitQuery } from "./queries"
import { SplitChanges } from "./SplitChanges"

export interface DraftState {
  splitId?: string
  name?: string
  draft?: SplitParameters
  updating?: Pick<SplitVersion, "id" | "version" | "signature">
}

interface Props {
  data: DatasetDetail
  state: DraftState
  onChange: (next: DraftState) => void
  onLocate: (file: DatasetMember) => void
  onFindCells: () => void
  onPredict: (splitId: string) => void
  onExperiment: (splitId: string) => void
}

export function SplitEditor({ data, state, onChange, onLocate, onFindCells, onExperiment, onPredict }: Props) {
  const { version, splits } = data
  const { message, modal } = App.useApp()
  const cache = useQueryClient()
  const original = splits.find((v) => v.id === state.splitId)
  const saved = state.draft ? undefined : original
  const copy = () => copyName(original?.name || version.name, splits)
  const updating = saved ? undefined : state.updating
  const locked = saved ? splitUsage(saved) : ""
  const parameters = state.draft ?? (version.labelled ? defaultParameters : inferenceParameters)
  const [debounced, setDebounced] = useState(parameters)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(parameters), 170)
    return () => window.clearTimeout(timer)
  }, [parameters])
  const reference = useQuery(splitQuery(version.id, saved?.id ?? ""))
  const editing = useQuery({
    ...previewQuery(version.id, debounced),
    enabled: !saved && validRatios(debounced),
    placeholderData: keepPreviousData,
  })
  const result = saved ? reference : editing
  const pending = !saved && (debounced !== parameters || editing.isFetching || !validRatios(parameters))
  const preview = result.data
  const inference = preview?.parameters.mode === "inference"
  const evaluation = inference || (!!preview && !preview.counts.train)
  const download = useMutation({
    mutationFn: async () => {
      if (!saved || !preview) return
      const names = await cache.fetchQuery(referencesQuery)
      const label = names.find((r) => r.key === saved.binding)?.label
      if (!label) throw new Error("划分已变更，请刷新后重新导出。")
      exportSplit(data, saved, preview, label)
    },
    onError: (error) => void message.error(error.message),
  })
  const save = useMutation({
    mutationFn: ({ input, update }: { input: SaveSplit; update: boolean }) => {
      const path = `datasets/${version.id}/splits`
      return update && updating
        ? request<SavedVersion>(`${path}/${updating.id}`, {
            method: "PUT",
            body: JSON.stringify({ ...input, previous: updating.signature }),
          })
        : request<SavedVersion>(path, { method: "POST", body: JSON.stringify(input) })
    },
    onSuccess: async (saved, { input }) => {
      await cache.invalidateQueries({ queryKey: splitQuery(version.id, saved.id).queryKey })
      await refreshVersions(cache, version.id)
      onChange({ splitId: saved.id })
      message.success(`${saved.reused ? "已打开" : "已保存"}「${input.name || version.name}」`)
    },
    onError: (error: Error) => {
      void refreshVersions(cache, version.id)
      message.error(error.message)
    },
  })
  function draft(next: SplitParameters) {
    onChange({ splitId: state.splitId, draft: next, updating, name: state.name })
  }
  function begin(next: SplitParameters, target?: SplitVersion) {
    onChange({
      splitId: state.splitId,
      draft: next,
      updating: target,
      name: target?.name || (original && !target ? copy() : version.name),
    })
  }
  const name = (state.name ?? version.name).trim()
  const conflicting = !saved && splits.some((s) => s.id !== updating?.id && s.name.toLowerCase() === name.toLowerCase())
  const disabled = !name || conflicting || !preview || !!preview.blockers.length || pending || !!result.error
  function submit(update: boolean) {
    if (!preview || disabled) return
    const label = !update && updating && original?.name === name ? copy() : name
    save.mutate({
      input: { parameters: preview.parameters, signature: preview.signature, name: label },
      update,
    })
  }
  if (state.splitId && !original) return <Alert type="warning" title="该划分已删除，请重新选择。" />
  return (
    <>
      <div className="split-bar split-heading">
        {saved ? (
          <h2>划分成员</h2>
        ) : (
          <>
            <h2>{updating ? "编辑划分" : original ? "复制划分" : "新建划分"}</h2>
            <Input
              className="split-picker"
              placeholder="填写划分名称"
              aria-label="划分名称"
              status={conflicting || !name ? "error" : undefined}
              maxLength={80}
              value={state.name ?? version.name}
              onChange={(e) => onChange({ ...state, draft: parameters, name: e.target.value })}
            />
            {conflicting && <span className="negative">已有同名划分</span>}
          </>
        )}
        {saved && (
          <ManageResource
            version={version}
            split={saved}
            disabled={save.isPending}
            onRemoved={() => onChange({ splitId: splits.find((s) => s.id !== saved.id)?.id })}
          />
        )}
        <span className="spacer" />
        <ImportSplit data={data} disabled={save.isPending} onDraft={(parameters) => begin(parameters)} />
        {preview && !pending && <SplitChanges data={data} saved={saved} current={preview} />}
        {saved ? (
          <>
            <Button
              icon={<Download size={14} />}
              disabled={!preview}
              loading={download.isPending}
              onClick={() => download.mutate()}
            >
              导出划分 JSON
            </Button>
            {!locked && (
              <Button
                icon={<FilePenLine size={15} />}
                disabled={!preview}
                onClick={() => preview && begin(preview.parameters, saved)}
              >
                编辑划分
              </Button>
            )}
            <Button
              icon={<CopyPlus size={15} />}
              disabled={!preview}
              onClick={() => preview && begin(preview.parameters)}
            >
              复制划分
            </Button>
            {!evaluation && !!(saved.counts.test || saved.counts.validation) && (
              <Button disabled={!preview} onClick={() => onPredict(saved.id)}>
                选择评估模型
              </Button>
            )}
            <Button
              type="primary"
              icon={<FlaskConical size={15} />}
              disabled={!preview}
              onClick={() => (evaluation ? onPredict(saved.id) : onExperiment(saved.id))}
            >
              {evaluation ? (inference ? "选择推理模型" : "选择评估模型") : "新建训练实验"}
            </Button>
          </>
        ) : (
          <>
            <Button
              icon={<RotateCcw size={14} />}
              onClick={() => {
                const close = () => onChange({ splitId: state.splitId })
                if (!state.draft) return close()
                modal.confirm({
                  title: original ? "放弃当前划分的修改？" : "重置划分设置？",
                  content: "已保存的成员和划分不会改变。",
                  okText: "放弃修改",
                  cancelText: "继续编辑",
                  onOk: close,
                })
              }}
              disabled={!state.draft || save.isPending}
            >
              {original ? "取消编辑" : "重置"}
            </Button>
            {updating && (
              <Button disabled={disabled || save.isPending} onClick={() => submit(false)}>
                另存为新划分
              </Button>
            )}
            <Button
              type="primary"
              icon={<Save size={15} />}
              loading={save.isPending}
              disabled={disabled}
              onClick={() => submit(!!updating)}
            >
              {updating ? "保存修改" : "保存划分"}
            </Button>
          </>
        )}
      </div>
      {!saved ? (
        <ConfigProvider componentDisabled={save.isPending}>
          <PartitionSettings value={parameters} onChange={draft} preview={pending ? undefined : preview} />
        </ConfigProvider>
      ) : (
        preview && (
          <p className="fine-print">
            {preview.parameters.mode === "random"
              ? `按比例随机 · 种子 ${preview.parameters.seed} · 训练 / 验证 / 测试目标比例 ${preview.parameters.ratios.train}% / ${preview.parameters.ratios.validation}% / ${preview.parameters.ratios.test}%`
              : inference
                ? "仅推理 · 无标签成员只保留预测"
                : "手动分配"}{" "}
            · 已指定 {preview.parameters.pins.length} 项{" "}
            {locked ? ` · 已被 ${locked} 引用，复制后可修改` : " · 尚无引用，可直接编辑"}
          </p>
        )
      )}
      {result.error && <Alert title={result.error.message} type="error" />}
      {!result.error && !preview && (saved || validRatios(parameters)) && <Spin />}
      {preview && (
        <>
          {!pending && !!preview.blockers.length && (
            <Alert
              type="warning"
              showIcon
              title={preview.blockers.join(" ")}
              description={
                preview.missingCells && data.sourcePresent ? (
                  <>
                    <button type="button" className="link" onClick={onFindCells}>
                      查找有 EOL 的电芯
                    </button>
                    ，选齐所需文件后点击“保存数据集 → 追加版本”。原版本保持不变。
                  </>
                ) : undefined
              }
            />
          )}
          {!pending && !!preview.warnings.length && <p className="fine-print">{preview.warnings.join(" ")}</p>}
          {pending && (
            <span className="context" role="status">
              {validRatios(parameters) ? "正在更新预览…" : "修正比例后更新预览"}
            </span>
          )}
          <MemberTable
            version={data.version}
            key={saved?.id ?? "draft"}
            preview={preview}
            busy={pending || save.isPending}
            members={data.members}
            onLocate={onLocate}
            onAssign={saved ? undefined : (pins) => draft({ ...parameters, pins })}
          />
        </>
      )}
    </>
  )
}
