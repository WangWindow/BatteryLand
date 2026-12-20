import { Button, Select } from "antd"
import { useState } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import { type SourceModel, weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { decimal, size } from "../../ui/format"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
import { weightYaml } from "../experiments/yaml"
import { StartTransfer } from "../transfer/StartTransfer"
import { Evaluation, type EvaluationActions } from "./Evaluation"
import { Export } from "./Export"

interface Props extends EvaluationActions {
  dark: boolean
  run: SourceModel
  onRun: (id: string) => void
  onSelect: (id: string) => void
}
export function Weights({ run, onRun, onSelect, ...props }: Props) {
  const [preview, setPreview] = useState(false)
  const [key, setKey] = useState("")
  const weight = run.weights.find((w) => w.name === key) ?? run.weights[0]
  if (!weight) return <p>此运行没有可用的训练权重。请核对运行产物。</p>
  const { config } = run
  const filename = "model.safetensors"
  const path = `runs/${run.id}/artifacts/${encodeURIComponent(`checkpoint/${filename}`)}`
  const download = `R${run.number}-${filename}`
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
        {run.clients?.length ? (
          <>
            <span>联邦全局权重 · {run.clients.length} 个客户端</span>
            {run.clients.map((p) => (
              <span key={p.client}>
                C{p.client} · {partitionLabel(p)}
              </span>
            ))}
          </>
        ) : (
          `${partitionLabel(run)} · 原生训练权重`
        )}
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
        <dd>{run.labels ? `均值 ${decimal(run.labels.mean)} · 尺度 ${decimal(run.labels.scale)}` : "—"}</dd>
        <dt>检查点</dt>
        <dd>
          <div className="model-line">
            <Select
              aria-label="选择训练权重"
              value={weight.name}
              onChange={setKey}
              options={run.weights.map((w) => ({
                value: w.name,
                label: `${weightLabel(w.epoch)} · ${w.name}`,
              }))}
            />
            <span>{size(weight.bytes)}</span>
            <Button onClick={() => setPreview(true)}>预览权重</Button>
            <DownloadFile path={path} name={download} />
            {preview && (
              <ArtifactPreview
                path={path}
                name={filename}
                title={filename}
                download={download}
                bytes={weight.bytes}
                dark={props.dark}
                onClose={() => setPreview(false)}
              />
            )}
          </div>
        </dd>
        <dt>SHA-256</dt>
        <dd>
          <code>{weight.digest}</code>
        </dd>
      </dl>
      <p className="fine-print">
        评估时按原运行配置重建网络，从 <code>model.safetensors</code>{" "}
        读取权重，并使用同一检查点的标签缩放参数。下载只包含权重文件。需要独立推理时，请导出 CPU 推理包。
      </p>
      <Evaluation
        {...props}
        origin={{ weights: run.id }}
        preferred={run.clients?.length ? undefined : run.config.split_id}
        name={`R${run.number} · ${run.config.model}`}
        cycles={config.early_cycles}
        points={config.points_per_cycle}
        template={(p, role, title) => weightYaml(p, run, weight, role, title)}
      />
    </article>
  )
}
