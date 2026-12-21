import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Segmented, Select, Spin } from "antd"
import { FlaskConical } from "lucide-react"
import { useState } from "react"
import { hasExportInputs } from "../../../contracts/compute/components/catalog"
import { type EvaluationAsset, onnxInput } from "../../../contracts/compute/onnx"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { EvaluationRole } from "../../../contracts/http/experiments"
import { type DeploymentTarget, deployment } from "../../../contracts/http/models"
import type { SourceModel, WeightRef } from "../../../contracts/http/transfer"
import { count, predictionLabel } from "../../ui/format"
import { roleLabels } from "../datasets/labels"
import { inferenceIssue, skippedHint } from "../experiments/eligibility"
import { partitionsQuery } from "../experiments/queries"
import { onnxYaml, weightYaml } from "../experiments/yaml"

export interface EvaluationSelection {
  split: string
  role?: EvaluationRole
}

export interface EvaluationActions {
  visible: boolean
  evaluation: EvaluationSelection
  onEvaluationChange: (selection: EvaluationSelection) => void
  onExperiment: (version: string, split: string, name: string, yaml: string) => void
  onBrowse: (version?: string, split?: string) => void
}

type Source =
  | { run: SourceModel; weight: WeightRef; asset?: never }
  | { asset: EvaluationAsset; run?: never; weight?: never }

/** Both model formats use the same split, label and training-overlap checks. */
export function Evaluation({
  run,
  weight,
  asset,
  visible,
  evaluation,
  onEvaluationChange,
  onExperiment,
  onBrowse,
}: EvaluationActions & Source) {
  const [single, setSingle] = useState(false)
  const targets = asset?.manifest.targets ?? []
  const [device, setDevice] = useState<DeploymentTarget>(targets[0] ?? "cpu")
  const name = asset ? asset.displayName : run.name
  const config = asset ? onnxInput(asset.manifest) : run.config
  const { early_cycles: cycles } = config
  const preferred = asset ? asset.splitId : run.clients?.length ? undefined : run.config.split_id
  const splits = useQuery({ ...partitionsQuery({ cutoff: cycles }), enabled: visible })
  const list = splits.data ?? []
  const selected = evaluation.split
    ? list.find((p) => p.id === evaluation.split)
    : (list.find((p) => p.id === preferred && (p.counts.test || p.counts.validation)) ??
      list.find((p) => p.counts.test || p.counts.validation))
  // Never silently substitute the test set for a validation group the user selected.
  const role = evaluation.role ?? (selected?.counts.validation && !selected.counts.test ? "validation" : "test")
  const match = useQuery({
    ...partitionsQuery({
      weights: asset ? (asset.sourceId ?? undefined) : run.imported ? undefined : run.id,
      role,
      cutoff: cycles,
    }),
    enabled: visible && !!selected,
  })
  const part = match.data?.find((p) => p.id === selected?.id)
  const found = part && inferenceIssue(part, config, role)
  const problem = found && found.blocking === false ? undefined : found?.message
  const caution = found?.blocking === false ? found.message : undefined
  const skipped = part && skippedHint(part, cycles, role)
  const error = splits.error ?? match.error
  const pending = splits.isPending || (!!selected && match.isPending)
  const label = part?.counts[role] && part.unlabelled === part.counts[role] ? "推理" : "评估"
  function start() {
    if (!part || problem) return
    const dataset = name.includes(part.dataset) ? "" : `${part.dataset.slice(0, 24)} · `
    const suffix = ` · ${dataset}${roleLabels[role]}组${label}`
    const title = name.slice(0, 80 - suffix.length).trimEnd() + suffix
    const yaml = asset ? onnxYaml(part, asset, role, title, device) : weightYaml(part, run, weight, role, title, single)
    onExperiment(part.versionId, part.id, title, yaml)
  }
  return (
    <section className="model-section">
      <h2>评估数据</h2>
      {(asset ? !asset.sourceId : !!run.imported) && (
        <p className="context">导入模型没有关联训练数据，请核对评估电芯与训练电芯是否独立。</p>
      )}
      {asset ? (
        <div className="model-line">
          <span>推理设备</span>
          <Segmented<DeploymentTarget>
            aria-label="ONNX 推理设备"
            value={device}
            onChange={setDevice}
            options={targets.map((value) => ({ value, label: deployment[value].label }))}
          />
        </div>
      ) : (
        hasExportInputs(run.config) && (
          <Checkbox checked={single} onChange={(event) => setSingle(event.target.checked)}>
            与 ONNX 对齐 · 完整窗口，逐块计时
          </Checkbox>
        )
      )}
      <div className="model-line">
        <Select
          className="model-split"
          aria-label="评估数据划分"
          showSearch={{ optionFilterProp: "label" }}
          loading={splits.isLoading}
          value={selected?.id}
          placeholder="请选择划分"
          onChange={(split) => onEvaluationChange({ split })}
          options={list.map((p) => ({
            value: p.id,
            disabled: !p.counts.validation && !p.counts.test,
            label: `${partitionLabel(p)} · 验证 ${count(p.counts.validation)} / 测试 ${count(p.counts.test)}`,
          }))}
        />
        <Segmented<EvaluationRole>
          aria-label="评估组"
          value={role}
          onChange={(role) => selected && onEvaluationChange({ split: selected.id, role })}
          options={(["validation", "test"] as const).map((key) => ({
            value: key,
            label: `${roleLabels[key]}组`,
            disabled: !selected?.counts[key],
          }))}
        />
        <Button
          icon={<FlaskConical size={15} />}
          type="primary"
          disabled={!part || !!error || !!problem}
          onClick={start}
        >
          配置{label}实验
        </Button>
        <Button type="link" onClick={() => onBrowse(selected?.versionId, selected?.id)}>
          查看划分
        </Button>
      </div>
      {error ? (
        <Alert
          type="error"
          title={error.message}
          action={<Button onClick={() => void (splits.error ? splits : match).refetch()}>重试</Button>}
        />
      ) : pending ? (
        <Spin size="small" />
      ) : evaluation.split && !selected ? (
        <Alert type="warning" title="所选划分已不可用，请重新选择评估数据。" />
      ) : !part ? (
        <p>请先创建含验证组或测试组的数据划分。</p>
      ) : (
        <>
          <p className="model-line">
            <span className={problem ? "caution" : "positive"}>{problem ? "请核对输入" : "输入匹配"}</span>
            <span>
              {roleLabels[role]}组 {count(part.counts[role])} 块 · 有真值 {count(part.counts[role] - part.unlabelled)}{" "}
              块
            </span>
            {skipped && <span>{skipped}</span>}
            <span>{single ? `前 ${cycles} 圈 · 单次预测` : predictionLabel(config)}</span>
          </p>
          {problem && <Alert type="warning" showIcon title={problem} />}
          {caution && <Alert type="warning" showIcon title={caution} />}
          {!!part.unlabelled && <p className="fine-print">{count(part.unlabelled)} 块没有 EOL，仅保留预测。</p>}
        </>
      )}
    </section>
  )
}
