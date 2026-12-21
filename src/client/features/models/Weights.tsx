import { Button } from "antd"
import { useState } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import { type SourceModel, weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { decimal, downloadPrefix, inputShape, size } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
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
  const weight = run.weights[0]
  if (!weight) return <p>此运行没有可用的训练权重。请核对运行产物。</p>
  const { config } = run
  const filename = "model.safetensors"
  const path = `runs/${run.id}/artifacts/${encodeURIComponent(`checkpoint/${filename}`)}`
  const download = `${downloadPrefix(run)}-${filename}`
  return (
    <article className="model-detail">
      <div className="model-line">
        <h2>{run.name}</h2>
        <span className="spacer" />
        <Button type="link" onClick={() => onRun(run.id)}>
          查看来源实验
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
                客户端 {p.client} · {partitionLabel(p)}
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
          {config.model}
          {config.platform?.factory.type && ` · ${config.platform.factory.type}`}
        </dd>
        <dt>输入</dt>
        <dd>{inputShape(config)}</dd>
        <dt>{config.platform?.factory.params.log_eol === true ? "log(EOL)" : "标签缩放"}</dt>
        <dd>{run.labels ? `均值 ${decimal(run.labels.mean)} · 尺度 ${decimal(run.labels.scale)}` : "—"}</dd>
        <dt>检查点</dt>
        <dd>
          <div className="model-line">
            <span>{weightLabel(weight.epoch)}</span>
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
          <TechnicalValue value={weight.digest} />
        </dd>
      </dl>
      <Evaluation {...props} run={run} weight={weight} />
    </article>
  )
}
