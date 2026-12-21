import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Segmented, Select, Spin } from "antd"
import { FlaskConical } from "lucide-react"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { EvaluationRole } from "../../../contracts/http/experiments"
import type { SourceModel, WeightRef } from "../../../contracts/http/transfer"
import { count, predictionLabel } from "../../ui/format"
import { roleLabels } from "../datasets/labels"
import { inferenceIssue, skippedHint, windowHint } from "../experiments/eligibility"
import { partitionsQuery } from "../experiments/queries"
import { weightYaml } from "../experiments/yaml"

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

/** Evaluate one archived checkpoint against just the selected group. */
export function Evaluation({
  run,
  weight,
  visible,
  evaluation,
  onEvaluationChange,
  onExperiment,
  onBrowse,
}: EvaluationActions & { run: SourceModel; weight: WeightRef }) {
  const { name, config } = run
  const { early_cycles: cycles } = config
  const preferred = run.clients?.length ? undefined : config.split_id
  const splits = useQuery({ ...partitionsQuery({ cutoff: cycles }), enabled: visible })
  const list = splits.data ?? []
  const selected = evaluation.split
    ? list.find((p) => p.id === evaluation.split)
    : (list.find((p) => p.id === preferred && (p.counts.test || p.counts.validation)) ??
      list.find((p) => p.counts.test || p.counts.validation))
  // Never silently substitute the test set for a validation group the user selected.
  const role = evaluation.role ?? (selected?.counts.validation && !selected.counts.test ? "validation" : "test")
  const match = useQuery({
    ...partitionsQuery({ weights: run.id, role, cutoff: cycles }),
    enabled: visible && !!selected,
  })
  const part = match.data?.find((p) => p.id === selected?.id)
  const found = part && inferenceIssue(part, config, role)
  const problem = found && found.blocking === false ? undefined : found?.message
  const caution = found?.blocking === false ? found.message : undefined
  const error = splits.error ?? match.error
  const pending = splits.isPending || (!!selected && match.isPending)
  const label = part?.counts[role] && part.unlabelled === part.counts[role] ? "推理" : "评估"
  function start() {
    if (!part || problem) return
    const dataset = name.includes(part.dataset) ? "" : `${part.dataset.slice(0, 24)} · `
    const title = `${name.slice(0, 70 - dataset.length)} · ${dataset}${roleLabels[role]}组${label}`
    onExperiment(part.versionId, part.id, title, weightYaml(part, run, weight, role, title))
  }
  return (
    <section className="model-section">
      <h2>评估数据</h2>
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
            <span>{skippedHint(part, cycles, role) ?? windowHint(part)}</span>
            <span>{predictionLabel(config)}</span>
          </p>
          {problem && <Alert type="warning" showIcon title={problem} />}
          {caution && <Alert type="warning" showIcon title={caution} />}
          {!!part.unlabelled && <p className="fine-print">{count(part.unlabelled)} 块没有 EOL，仅保留预测。</p>}
        </>
      )}
    </section>
  )
}
