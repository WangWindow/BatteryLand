import { useQuery } from "@tanstack/react-query"
import { Alert, Button, ConfigProvider, Spin } from "antd"
import { ArrowLeft, Plus } from "lucide-react"
import { useState } from "react"
import { sourceMismatch, transferRunCount } from "../../../contracts/compute/transfer"
import { isOnnx, isWeightEvaluation } from "../../../contracts/http/experiments"
import { sourceLabel, weightLabel } from "../../../contracts/http/transfer"
import type { EditorTarget } from "../../editor/completions"
import { weightKey } from "../models/queries"
import { Domains } from "../transfer/Domains"
import { StartTransfer } from "../transfer/StartTransfer"
import { DraftToolbar } from "./DraftToolbar"
import { createFrom } from "./document"
import { ExperimentList } from "./ExperimentList"
import { ImportYaml } from "./ImportYaml"
import { PartitionPicker } from "./PartitionPicker"
import { type ExperimentGroup, type ExperimentRequest, experimentGroups, experimentsQuery } from "./queries"
import { useDraft } from "./useDraft"
import { useExperimentInputs } from "./useExperimentInputs"
import { YamlEditor } from "./YamlEditor"
import "./experiments.css"

interface Props {
  dark: boolean
  visible: boolean
  start?: ExperimentRequest
  group: ExperimentGroup
  onGroup: (group: ExperimentGroup) => void
  onConsume: () => void
  onRun: (id: string) => void
  onModel: (id: string) => void
  onBrowse: (versionId?: string, splitId?: string) => void
}

export default function Experiments({
  dark,
  visible,
  start,
  group,
  onGroup,
  onConsume,
  onRun,
  onBrowse,
  onModel,
}: Props) {
  const [focus, setFocus] = useState<{ session: number; target: EditorTarget }>()
  const experiments = useQuery(experimentsQuery)
  const list = experiments.data ?? []
  const draft = useDraft(list, start, onGroup, onConsume, onRun)
  const locate = (target: EditorTarget) => setFocus({ session: draft.session, target })
  const target = focus?.session === draft.session ? focus.target : undefined
  const { item, config, busy, switchTo } = draft
  const inputs = useExperimentInputs(config, visible)
  const { first, part, asset, weightRun, source, weights, transfer, loading, issue } = inputs
  const error = experiments.error ?? inputs.error
  const fresh = () => {
    switchTo(
      createFrom(
        {
          version: first?.versionId ?? "",
          split: first?.id ?? "",
          name: first ? `${first.dataset} · EOL 基线` : "EOL 基线",
        },
        inputs.options,
      ),
    )
  }
  if (experiments.isLoading || (loading && !item))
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
          <ImportYaml onOpen={switchTo} />
          {!item && (
            <>
              <Button onClick={() => onModel("")}>模型评估</Button>
              <StartTransfer
                onBrowse={() => onBrowse()}
                onStart={(version, split, name, yaml) =>
                  switchTo(createFrom({ version, split, name, yaml }, inputs.options))
                }
              />
              <Button icon={<Plus size={15} />} type="primary" onClick={fresh}>
                新建实验
              </Button>
            </>
          )}
        </div>
        {!item ? (
          <ExperimentList key={group} list={list} group={group} draft={draft} onBrowse={onBrowse} onRun={onRun} />
        ) : (
          <>
            <DraftToolbar
              draft={draft}
              list={list}
              part={part}
              blocked={loading || !!error || !!issue}
              dark={dark}
              onRun={onRun}
            />
            {loading && (
              <span className="context" role="status">
                正在核对实验输入…
              </span>
            )}
            <PartitionPicker draft={draft} inputs={inputs} onBrowse={onBrowse} />
            {isOnnx(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(config.model_asset_id)}>
                  {asset?.name ?? "ONNX 模型"}
                </button>
                <span className="context">
                  CPU 点预测{asset?.origin === "upload" && " · 请核对外部模型的训练数据与评估组是否独立"}
                </span>
              </div>
            )}
            {isWeightEvaluation(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(weightKey(config.weight_run_id))}>
                  训练权重 {weightRun && sourceLabel(weightRun)} · {config.checkpoint}
                </button>
                <span className="context">{config.model} · 沿用原网络和标签缩放</span>
              </div>
            )}
            {transfer && source && weights && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onRun(source.id)}>
                  源权重 {sourceLabel(source)} · {source.dataset}
                </button>
                <span className="context">
                  {weightLabel(weights.epoch)} · 共 {transferRunCount(transfer)} 次运行
                </span>
                {part && !part.overlap && !sourceMismatch(transfer, source) && (
                  <Domains dark={dark} config={transfer} source={source} target={part} />
                )}
              </div>
            )}
            <YamlEditor key={draft.session} draft={draft} inputs={inputs} dark={dark} target={target} locate={locate} />
          </>
        )}
      </ConfigProvider>
    </div>
  )
}
