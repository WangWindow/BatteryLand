import { useQuery } from "@tanstack/react-query"
import { Alert, Button, ConfigProvider, Select, Spin } from "antd"
import { Archive, Plus } from "lucide-react"
import { useState } from "react"
import { checkpointPath } from "../../../contracts/compute/references"
import { methodName, sourceMismatch, transferRunCount } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import { baselineName, isOnnx, isWeightEvaluation } from "../../../contracts/http/experiments"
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
  onEvaluate: (model?: string) => void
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
  const inputs = useExperimentInputs(config, visible && !draft.result && !draft.archived, draft.registry.data)
  const { first, part, weightRun, source, weights, transfer, loading, issue } = inputs
  const error = experiments.error ?? inputs.error
  const fresh = () => {
    draft.create({
      version: first?.versionId ?? "",
      split: first?.id ?? "",
      name: baselineName(first && partitionLabel(first)),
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
        {!item && (
          <div className="experiment-row experiment-heading">
            <h1>{experimentGroups[group]}</h1>
            <span className="spacer" />
            {(group === "archived" || list.some((e) => e.kind !== "federated" && e.archived)) && (
              <Button
                type="text"
                icon={<Archive size={15} />}
                onClick={() => switchTo(undefined, group === "archived" ? "all" : "archived")}
              >
                {group === "archived" ? "查看全部实验" : "已归档"}
              </Button>
            )}
            {group !== "archived" && <ImportYaml onOpen={switchTo} />}
            {group !== "archived" && <Button onClick={() => onEvaluate()}>新建评估实验</Button>}
            {group !== "archived" && (
              <StartTransfer
                onBrowse={() => onBrowse()}
                onStart={(version, split, name, yaml) => draft.create({ version, split, name, yaml })}
              />
            )}
            {group !== "archived" && (
              <Button icon={<Plus size={15} />} type="primary" onClick={fresh} loading={loading}>
                新建训练实验
              </Button>
            )}
          </div>
        )}
        {!item ? (
          <ExperimentList key={group} list={list} group={group} draft={draft} onBrowse={onBrowse} />
        ) : (
          <>
            <DraftToolbar draft={draft} list={list} part={part} blocked={loading || !!error || !!issue} dark={dark} />
            {loading && !draft.archived && (
              <span className="context" role="status">
                正在核对实验输入…
              </span>
            )}
            {transfer && !draft.archived && (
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
                      label: `${s.name} · ${w.epoch == null ? s.config.model : weightLabel(w.epoch, !!s.imported?.federated)}`,
                      disabled: !!sourceMismatch(transfer, s),
                      title: sourceMismatch(transfer, s) ?? (s.imported ? "导入权重" : partitionLabel(s)),
                      source: s.id,
                      imported: !!s.imported,
                      checkpoint: w.name,
                    })),
                  )}
                  onChange={(_, opt) => {
                    if (opt && !Array.isArray(opt))
                      draft.edit({
                        source_run_id: opt.source,
                        source_checkpoint: opt.checkpoint,
                        pretrain_path: checkpointPath(opt.source, opt.imported),
                      })
                  }}
                />
                {source && (
                  <span className="context">
                    {source.imported ? "导入权重" : partitionLabel(source)} · {source.config.model}
                  </span>
                )}
                <span className="context">
                  {transfer.transfer_strategies.map((s) => methodName[s]).join("、")} · 本次{" "}
                  {transferRunCount(transfer)} 项
                </span>
              </div>
            )}
            {!draft.archived && <PartitionPicker draft={draft} inputs={inputs} onBrowse={onBrowse} />}
            {!draft.archived && isOnnx(config) && inputs.asset && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(config.model_asset_id)}>
                  ONNX · {inputs.asset.displayName}
                </button>
              </div>
            )}
            {!draft.archived && isWeightEvaluation(config) && weightRun && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(weightKey(config.weight_run_id))}>
                  训练权重 · {weightRun?.name}
                </button>
                <span className="context">{config.model}</span>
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
