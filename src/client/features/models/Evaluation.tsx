import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Segmented, Select, Spin } from "antd"
import { FlaskConical } from "lucide-react"
import { useState } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { EvaluationRole, Partition } from "../../../contracts/http/experiments"
import type { ModelAsset, ModelManifest } from "../../../contracts/http/models"
import type { SourceModel, WeightRef } from "../../../contracts/http/transfer"
import { count } from "../../ui/format"
import { roleLabels } from "../datasets/labels"
import { inferenceIssue, skippedHint, windowHint } from "../experiments/eligibility"
import { partitionsQuery } from "../experiments/queries"
import { inferenceYaml, weightYaml } from "../experiments/yaml"

export interface EvaluationActions {
  visible: boolean
  predictionSplit: string
  onPredictionSplit: (id: string) => void
  onExperiment: (version: string, split: string, name: string, yaml: string) => void
  onBrowse: (version?: string, split?: string) => void
}

interface EvaluationInput {
  origin: { model: string } | { weights: string }
  external?: boolean
  preferred?: string | null
  cycles: number
  points: number
  name: string
  template: (part: Partition, role: EvaluationRole, name: string) => string
}

export function onnxInput(asset: ModelAsset, info: ModelManifest): EvaluationInput {
  return {
    origin: { model: asset.id },
    preferred: asset.splitId,
    external: asset.origin === "upload",
    name: asset.displayName,
    cycles: info.shape[1],
    points: info.shape[3],
    template: (part, role, title) => inferenceYaml(part, info, asset.id, role, title),
  }
}

export function weightInput(run: SourceModel, weight: WeightRef): EvaluationInput {
  return {
    origin: { weights: run.id },
    preferred: run.clients?.length ? undefined : run.config.split_id,
    name: run.name,
    cycles: run.config.early_cycles,
    points: run.config.points_per_cycle,
    template: (part, role, title) => weightYaml(part, run, weight, role, title),
  }
}

/** Match the selected input group, independent of any other groups in its split. */
export function Evaluation({
  origin,
  external,
  preferred,
  cycles,
  points,
  name,
  template,
  visible,
  predictionSplit,
  onPredictionSplit,
  onExperiment,
  onBrowse,
}: EvaluationActions & EvaluationInput) {
  const [chosen, setChosen] = useState<{ split: string; role: EvaluationRole }>()
  const splits = useQuery({ ...partitionsQuery({ cutoff: cycles }), enabled: visible })
  const list = splits.data ?? []
  const selected = predictionSplit
    ? list.find((p) => p.id === predictionSplit)
    : (list.find((p) => p.id === preferred && (p.counts.test || p.counts.validation)) ??
      list.find((p) => p.counts.test || p.counts.validation))
  const role =
    chosen && chosen.split === selected?.id && selected.counts[chosen.role]
      ? chosen.role
      : selected?.counts.validation && !selected.counts.test
        ? "validation"
        : "test"
  const match = useQuery({ ...partitionsQuery({ ...origin, role, cutoff: cycles }), enabled: visible && !!selected })
  const part = match.data?.find((p) => p.id === selected?.id)
  const found = part && inferenceIssue(part, cycles, role)
  // 记录少于窗口的电芯由平台补零：只提示，仍可评估
  const problem = found && found.blocking === false ? undefined : found?.message
  const caution = found?.blocking === false ? found.message : undefined
  const error = splits.error ?? match.error
  const pending = splits.isPending || (!!selected && match.isPending)
  const label = part?.counts[role] && part.unlabelled === part.counts[role] ? "推理" : "评估"
  function start() {
    if (!part || problem) return
    const dataset = name.includes(part.dataset) ? "" : `${part.dataset.slice(0, 24)} · `
    const title = `${name.slice(0, 70 - dataset.length)} · ${dataset}${roleLabels[role]}组${label}`
    onExperiment(part.versionId, part.id, title, template(part, role, title))
  }
  return (
    <section className="model-section">
      <h2>评估数据</h2>
      <div className="model-line">
        <Select
          className="model-split"
          aria-label="推理数据划分"
          showSearch={{ optionFilterProp: "label" }}
          loading={splits.isLoading}
          value={selected?.id}
          placeholder="请选择划分"
          onChange={onPredictionSplit}
          options={list.map((p) => ({
            value: p.id,
            disabled: !p.counts.validation && !p.counts.test,
            label: `${partitionLabel(p)} · 验证 ${count(p.counts.validation)} / 测试 ${count(p.counts.test)}`,
          }))}
        />
        <Segmented<EvaluationRole>
          aria-label="评估组"
          value={role}
          onChange={(role) => selected && setChosen({ split: selected.id, role })}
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
      ) : predictionSplit && !selected ? (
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
            <span>{skippedHint(part, cycles, role) ?? windowHint(part)}</span>
            <code>
              float32 [1, {cycles}, 3, {points}]
            </code>
          </p>
          {problem && (
            <Alert
              type="warning"
              showIcon
              title={problem}
              description="请更换评估组，或在数据集页面调整划分。模型要求的输入尺寸固定。"
            />
          )}
          {caution && <Alert type="warning" showIcon title={caution} />}
          <p className="fine-print">
            只读取所选组。
            {part.unlabelled
              ? `${count(part.unlabelled)} 块没有有效 EOL，仅保留预测。`
              : "仅在预测结束后使用真值计算误差。"}
            {external && "请核对外部模型的训练数据与这些电芯是否独立。输入形状匹配无法证明通道顺序和预处理相同。"}
          </p>
        </>
      )}
    </section>
  )
}
