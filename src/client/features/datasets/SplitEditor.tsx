import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, ConfigProvider, Input, Spin } from "antd"
import { ArrowLeft, CopyPlus, Download, FilePenLine, FlaskConical, RotateCcw, Save } from "lucide-react"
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
  splitLabel,
} from "../../../contracts/http/datasets"
import { request } from "../../api/http"
import { ManageResource, usage } from "./ManageResource"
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
  const saved = splits.find((v) => v.id === state.splitId)
  const updating = saved ? undefined : state.updating
  const locked = saved ? usage(saved) : ""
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
    onSuccess: async (saved) => {
      await cache.invalidateQueries({ queryKey: splitQuery(version.id, saved.id).queryKey })
      await refreshVersions(cache, version.id)
      onChange({ splitId: saved.id })
      message.success(`${saved.reused ? "已有相同的分配与规则，复用" : "已保存"}划分 ${saved.version}`)
    },
    onError: (error: Error) => {
      void refreshVersions(cache, version.id)
      message.error(error.message)
    },
  })
  function draft(next: SplitParameters) {
    onChange({ splitId: "", draft: next, updating, name: state.name })
  }
  function replace(next?: SplitParameters, target?: SplitVersion) {
    const apply = () => onChange({ splitId: "", draft: next, updating: target, name: target?.name })
    if (!state.draft) return apply()
    modal.confirm({
      title: "替换尚未保存的划分草稿？",
      content: "此次修改不会影响已保存的划分。",
      okText: "替换草稿",
      cancelText: "取消",
      onOk: apply,
    })
  }

  const disabled = !preview || !!preview.blockers.length || pending || !!result.error
  function submit(update: boolean) {
    if (!preview || disabled) return
    save.mutate({
      input: { parameters: preview.parameters, signature: preview.signature, name: state.name?.trim() || undefined },
      update,
    })
  }
  return (
    <>
      <div className="split-bar split-heading">
        <Button type="link" icon={<ArrowLeft size={14} />} onClick={() => onChange({ ...state, splitId: undefined })}>
          划分列表
        </Button>
        {saved ? (
          <h2>{splitLabel(saved.version, saved.name)}</h2>
        ) : (
          <>
            <h2>{updating ? `编辑划分 ${updating.version}` : "新建划分"}</h2>
            <Input
              className="split-picker"
              placeholder="划分名称（可选）"
              aria-label="划分名称"
              maxLength={80}
              value={state.name ?? ""}
              onChange={(e) => onChange({ ...state, draft: parameters, name: e.target.value })}
            />
          </>
        )}
        {saved && (
          <ManageResource
            version={version}
            split={saved}
            disabled={save.isPending}
            onRemoved={() => onChange(state.updating?.id === saved.id ? {} : { ...state, splitId: undefined })}
          />
        )}
        <span className="spacer" />
        {preview && !pending && <SplitChanges data={data} saved={saved} current={preview} />}
        {saved ? (
          <>
            <Button
              icon={<Download size={14} />}
              disabled={!preview}
              onClick={() => preview && exportSplit(data, saved, preview)}
            >
              导出划分 JSON
            </Button>
            {!locked && (
              <Button
                icon={<FilePenLine size={15} />}
                disabled={!preview}
                onClick={() => replace(preview?.parameters, saved)}
              >
                编辑划分
              </Button>
            )}
            <Button icon={<CopyPlus size={15} />} disabled={!preview} onClick={() => replace(preview?.parameters)}>
              复制为草稿
            </Button>
            <Button
              type="primary"
              icon={<FlaskConical size={15} />}
              disabled={!preview}
              onClick={() => (evaluation ? onPredict(saved.id) : onExperiment(saved.id))}
            >
              {evaluation ? (inference ? "选择推理模型" : "选择评估模型") : "创建实验"}
            </Button>
          </>
        ) : (
          <>
            <Button
              icon={<RotateCcw size={14} />}
              onClick={() => (updating ? onChange({ splitId: updating.id }) : replace())}
              disabled={!state.draft || save.isPending}
            >
              {updating ? "取消编辑" : "重置"}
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
              {updating ? `更新划分 ${updating.version}` : "保存划分"}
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
            version={data.version.id}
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
