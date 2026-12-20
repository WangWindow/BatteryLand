import { useQuery } from "@tanstack/react-query"
import { Alert, Button, ConfigProvider, Select, Spin } from "antd"
import { Archive, ArrowLeft, Plus } from "lucide-react"
import { useState } from "react"
import { methodName, sourceMismatch, transferRunCount } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import { isOnnx, isWeightEvaluation } from "../../../contracts/http/experiments"
import { weightLabel } from "../../../contracts/http/transfer"
import type { EditorTarget } from "../../editor/completions"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { weightKey } from "../models/queries"
import type { PreviewEstimate } from "../results/Results"
import { Domains } from "../transfer/Domains"
import { StartTransfer } from "../transfer/StartTransfer"
import { DraftToolbar } from "./DraftToolbar"
import { ExperimentList } from "./ExperimentList"
import { ImportYaml } from "./ImportYaml"
import { PartitionPicker } from "./PartitionPicker"
import { type ExperimentGroup, type ExperimentRequest, experimentGroups, experimentsQuery } from "./queries"
import { useDraft } from "./useDraft"
import { useExperimentInputs } from "./useExperimentInputs"
import { YamlEditor } from "./YamlEditor"
import "./experiments.css"

const ExperimentResults = feature(() => import("../runs/ExperimentResults"))

interface Props {
  onPreview: PreviewEstimate
  dark: boolean
  visible: boolean
  start?: ExperimentRequest
  group: ExperimentGroup
  onGroup: (group: ExperimentGroup) => void
  onConsume: () => void
  onRun: (id: string) => void
  onSelect: (id: string) => void
  onModel: (id: string) => void
  onEvaluate: (weights?: string) => void
  onBrowse: (versionId?: string, splitId?: string) => void
}

export default function Experiments({
  dark,
  visible,
  start,
  group,
  onGroup,
  onConsume,
  onSelect,
  onPreview,
  onRun,
  onBrowse,
  onModel,
  onEvaluate,
}: Props) {
  const [focus, setFocus] = useState<{ session: number; target: EditorTarget }>()
  const experiments = useQuery(experimentsQuery)
  const list = experiments.data ?? []
  const draft = useDraft(list, experiments.data && start, onGroup, onConsume, onSelect)
  const locate = (target: EditorTarget) => setFocus({ session: draft.session, target })
  const target = focus?.session === draft.session ? focus.target : undefined
  const { item, config, busy, switchTo } = draft
  const inputs = useExperimentInputs(config, visible && !draft.result)
  const { first, part, asset, weightRun, source, weights, transfer, loading, issue } = inputs
  const error = experiments.error ?? inputs.error
  const fresh = () => {
    draft.create({
      version: first?.versionId ?? "",
      split: first?.id ?? "",
      name: first ? `${partitionLabel(first)} · EOL 基线` : "EOL 基线",
    })
  }
  if (draft.result)
    return (
      <AsyncView label="实验详情">
        <ExperimentResults
          key={draft.session}
          draft={draft}
          experiment={draft.result}
          dark={dark}
          visible={visible}
          onModel={onModel}
          onEvaluate={onEvaluate}
          onBrowse={onBrowse}
          onRun={onRun}
          onPreview={onPreview}
        />
      </AsyncView>
    )
  if (experiments.isLoading)
    return (
      <div className="center">
        <Spin />
      </div>
    )
  return (
    <div className="page experiments-page">
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void experiments.refetch()
                inputs.retry()
              }}
            >
              重试
            </Button>
          }
        />
      )}
      {draft.pendingSwitch}
      <ConfigProvider componentDisabled={busy}>
        <div className="experiment-row experiment-heading">
          {item ? (
            <Button type="link" icon={<ArrowLeft size={15} />} onClick={() => switchTo()}>
              实验列表
            </Button>
          ) : (
            <h1>{experimentGroups[group]}</h1>
          )}
          <span className="spacer" />
          {!item && (group === "archived" || list.some((e) => e.kind !== "federated" && e.archived)) && (
            <Button
              type="text"
              icon={<Archive size={15} />}
              onClick={() => switchTo(undefined, group === "archived" ? "all" : "archived")}
            >
              {group === "archived" ? "查看全部实验" : "已归档"}
            </Button>
          )}
          {!item && group !== "archived" && <ImportYaml onOpen={switchTo} />}
          {!item && group !== "archived" && <Button onClick={() => onEvaluate()}>新建评估实验</Button>}
          {!item && group !== "archived" && (
            <StartTransfer
              onBrowse={() => onBrowse()}
              onStart={(version, split, name, yaml) => draft.create({ version, split, name, yaml })}
            />
          )}
          {!item && group !== "archived" && (
            <Button icon={<Plus size={15} />} type="primary" onClick={fresh} loading={loading}>
              新建训练实验
            </Button>
          )}
        </div>
        {!item ? (
          <ExperimentList key={group} list={list} group={group} draft={draft} onBrowse={onBrowse} />
        ) : (
          <>
            <DraftToolbar draft={draft} list={list} part={part} blocked={loading || !!error || !!issue} dark={dark} />
            {loading && (
              <span className="context" role="status">
                正在核对实验输入…
              </span>
            )}
            {transfer && (
              <div className="experiment-row partition-selection">
                <span className="context binding-label">源权重</span>
                <Select
                  className="experiment-picker"
                  size="small"
                  aria-label="切换源权重"
                  showSearch={{ optionFilterProp: "label" }}
                  placeholder="选择匹配网络结构的权重"
                  value={source && weights ? `${source.id}/${weights.name}` : undefined}
                  disabled={draft.archived || busy}
                  loading={loading}
                  options={inputs.sources.flatMap((s) =>
                    s.weights.map((w) => ({
                      value: `${s.id}/${w.name}`,
                      label: `${s.name} · ${weightLabel(w.epoch)}`,
                      disabled: !!sourceMismatch(transfer, s),
                      title: sourceMismatch(transfer, s) ?? partitionLabel(s),
                      source: s.id,
                      checkpoint: w.name,
                    })),
                  )}
                  onChange={(_, opt) => {
                    if (opt && !Array.isArray(opt))
                      draft.edit({ source_run_id: opt.source, source_checkpoint: opt.checkpoint })
                  }}
                />
                {source && (
                  <span className="context">
                    {partitionLabel(source)} · {source.config.model}
                  </span>
                )}
                <span className="context">
                  {transfer.transfer_strategies.map((s) => methodName[s]).join("、")} · 本次{" "}
                  {transferRunCount(transfer)} 项
                </span>
              </div>
            )}
            <PartitionPicker draft={draft} inputs={inputs} onBrowse={onBrowse} />
            {isOnnx(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(config.model_asset_id)}>
                  {asset ? asset.displayName : "ONNX 模型"}
                </button>
                <span className="context">
                  CPU 点预测{asset?.origin === "upload" && " · 请核对外部模型的训练数据与评估组是否独立"}
                </span>
              </div>
            )}
            {isWeightEvaluation(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(weightKey(config.weight_run_id))}>
                  训练权重 {weightRun?.name} · {config.checkpoint}
                </button>
                <span className="context">{config.model} · 沿用原网络和标签缩放</span>
              </div>
            )}
            <YamlEditor
              key={draft.session}
              draft={draft}
              inputs={inputs}
              dark={dark}
              target={target}
              locate={locate}
              domains={
                transfer &&
                source?.config.split_id &&
                weights &&
                part &&
                !part.overlap &&
                !sourceMismatch(transfer, source) && (
                  <Domains dark={dark} config={transfer} source={source} target={part} />
                )
              }
            />
          </>
        )}
      </ConfigProvider>
    </div>
  )
}
