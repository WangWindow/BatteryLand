import { Button, Select } from "antd"
import { useState } from "react"
import { type SourceModel, weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { size } from "../../ui/format"
import { weightYaml } from "../experiments/yaml"
import { StartTransfer } from "../transfer/StartTransfer"
import { Evaluation, type EvaluationActions } from "./Evaluation"
import { Export } from "./Export"
import { LabelScale } from "./LabelScale"
import { RegisteredWeight } from "./RegisteredWeight"

interface Props extends EvaluationActions {
  run: SourceModel
  onRun: (id: string) => void
  onSelect: (id: string) => void
}
export function Weights({ run, onRun, onSelect, ...props }: Props) {
  const [key, setKey] = useState("")
  const weight = run.weights.find((w) => w.name === key) ?? run.weights[0]
  if (run.external)
    return <RegisteredWeight run={run} meta={run.external} onRun={onRun} onSelect={onSelect} {...props} />
  if (!weight) return <p>此运行没有可用的训练权重。请核对运行产物。</p>
  const { config } = run
  return (
    <article className="model-detail">
      <div className="model-line">
        <h2>
          R{run.number} · {run.name}
        </h2>
        <span className="spacer" />
        <Button type="link" onClick={() => onRun(run.id)}>
          来源运行
        </Button>
        {!("source_run_id" in config) && !("federated_strategy" in config) && (
          <StartTransfer from={run.id} onStart={props.onExperiment} onBrowse={props.onBrowse} />
        )}
        <Export run={run} onOpen={onSelect} />
      </div>
      <div className="model-line context">
        {run.dataset} · D{run.version} / S{run.split} · 原生训练权重
      </div>
      <dl className="metadata">
        <dt>网络</dt>
        <dd>
          {config.model} · 隐藏维度 {config.width} · 圈内 {config.cycle_layers} 层 · 跨圈 {config.sequence_layers} 层
        </dd>
        <dt>输入</dt>
        <dd>
          每块电芯前 {config.early_cycles} 条记录 · 电压、倍率、相对容量 · 每圈 {config.points_per_cycle} 点
        </dd>
        <dt>标签缩放</dt>
        <dd>
          <LabelScale run={run} />
        </dd>
        <dt>检查点</dt>
        <dd>
          <div className="model-line">
            <Select
              aria-label="选择训练权重"
              value={weight.name}
              onChange={setKey}
              options={run.weights.map((w) => ({
                value: w.name,
                label: `${weightLabel(w.name, w.epoch)} · ${w.name}`,
              }))}
            />
            <span>{size(weight.bytes)}</span>
            <DownloadFile
              path={`runs/${run.id}/artifacts/${encodeURIComponent(weight.name === "checkpoint" ? "checkpoint/model.safetensors" : weight.name)}`}
              name={`R${run.number}-${weight.name}`}
            />
          </div>
        </dd>
        <dt>SHA-256</dt>
        <dd>
          <code>{weight.digest}</code>
        </dd>
      </dl>
      <p className="fine-print">
        评估时按原运行配置重建网络，从 NPZ 加载参数和标签缩放值。需要在其他环境推理时，可导出 ONNX 和配套代码。
      </p>
      <Evaluation
        {...props}
        origin={{ weights: run.id }}
        preferred={run.config.split_id}
        name={`R${run.number} · ${run.config.model}`}
        cycles={config.early_cycles}
        points={config.points_per_cycle}
        template={(p, role, title) => weightYaml(p, run, weight, role, title)}
      />
    </article>
  )
}
