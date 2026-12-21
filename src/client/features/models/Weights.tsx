import { useQueryClient } from "@tanstack/react-query"
import { Button, Dropdown } from "antd"
import { Ellipsis, PencilLine, Trash2 } from "lucide-react"
import { useState } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import { type SourceModel, weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { dateTime, decimal, downloadPrefix, inputShape, size } from "../../ui/format"
import { useRemoval, useRename } from "../../ui/ResourceActions"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
import { StartTransfer } from "../transfer/StartTransfer"
import type { EvaluationActions } from "./Evaluation"
import { Export } from "./Export"
import { refreshWeights, weightKey, weightsQuery } from "./queries"

interface Props extends Pick<EvaluationActions, "onExperiment" | "onBrowse"> {
  onEvaluate: (model: string) => void
  dark: boolean
  run: SourceModel
  onRun: (id: string) => void
  onSelect: (id: string) => void
}
export function Weights({ run, onRun, onSelect, ...props }: Props) {
  const [preview, setPreview] = useState<{ name: string; bytes: number }>()
  const client = useQueryClient()
  const rename = useRename()
  const remove = useRemoval()
  const refresh = () => Promise.all([refreshWeights(client), client.invalidateQueries({ queryKey: ["models"] })])
  const base = `weights/${run.id}`
  const discard = () =>
    void remove({
      path: base,
      label: "权重",
      onRemoved: async () => {
        client.setQueryData(weightsQuery.queryKey, (items) => items?.filter((item) => item.id !== run.id))
        onSelect("")
        await refresh()
      },
    })
  const weight = run.weights[0]
  if (!weight) return <p>此运行没有可用的训练权重。请核对运行产物。</p>
  const { config } = run
  const filename = "model.safetensors"
  const filePath = (name: string) =>
    run.imported ? `${base}/files/${name}` : `runs/${run.id}/artifacts/${encodeURIComponent(`checkpoint/${name}`)}`
  const path = filePath(filename)
  const download = `${downloadPrefix(run)}-${filename}`
  return (
    <>
      <div className="model-line">
        <h2>{run.name}</h2>
        <span className="spacer" />
        {!run.imported && (
          <Button type="link" onClick={() => onRun(run.id)}>
            查看来源实验
          </Button>
        )}
        {!("source_run_id" in config) && !("federated_strategy" in config) && (
          <StartTransfer from={run.id} onStart={props.onExperiment} onBrowse={props.onBrowse} />
        )}
        {run.imported && (
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "rename",
                  label: "重命名",
                  icon: <PencilLine size={14} />,
                  onClick: () => rename(base, "权重", run.name, refresh),
                },
                { key: "delete", label: "删除", icon: <Trash2 size={14} />, danger: true, onClick: discard },
              ],
            }}
          >
            <Button type="text" aria-label={`更多操作 ${run.name}`} icon={<Ellipsis size={16} />} />
          </Dropdown>
        )}
      </div>
      <div className="model-line context">
        {run.imported ? (
          <span>
            {run.imported.federated ? "导入的联邦权重" : run.imported.archive ? "实验归档" : "导入权重"} ·{" "}
            {run.imported.tensors} 个张量
          </span>
        ) : run.clients?.length ? (
          <>
            <span>联邦全局权重 · {run.clients.length} 个客户端</span>
            {run.clients.map((p) => (
              <span key={p.client}>
                客户端 {p.client} · {partitionLabel(p)}
              </span>
            ))}
          </>
        ) : (
          partitionLabel(run)
        )}
        <time>{dateTime(run.createdAt)}</time>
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
        <dt>训练权重</dt>
        <dd>
          <div className="model-line">
            {weight.epoch !== null && (
              <span>{weightLabel(weight.epoch, !!run.clients?.length || !!run.imported?.federated)}</span>
            )}
            <span>{size(weight.bytes)}</span>
            <Button onClick={() => setPreview({ name: filename, bytes: weight.bytes })}>预览权重</Button>
            <DownloadFile path={path} name={download} />
            <Button onClick={() => props.onEvaluate(weightKey(run.id))}>评估权重</Button>
            <Export run={run} onOpen={onSelect} />
            {preview && (
              <ArtifactPreview
                path={filePath(preview.name)}
                name={preview.name}
                title={preview.name}
                download={preview.name === filename ? download : preview.name}
                bytes={preview.bytes}
                dark={props.dark}
                onClose={() => setPreview(undefined)}
              />
            )}
          </div>
        </dd>
        {run.imported && (
          <>
            <dt>配套文件</dt>
            <dd>
              {run.imported.files
                .filter((f) => !f.name.endsWith(filename))
                .map((file) => {
                  const name = file.name.split("/").at(-1) ?? file.name
                  return (
                    <div key={file.name} className="model-line">
                      <button
                        className="link"
                        type="button"
                        aria-label={`预览 ${name}`}
                        onClick={() => setPreview({ name, bytes: file.bytes })}
                      >
                        {name}
                      </button>
                      <span className="context">{size(file.bytes)}</span>
                      <DownloadFile path={filePath(name)} name={name} />
                    </div>
                  )
                })}
            </dd>
          </>
        )}
        <dt>SHA-256</dt>
        <dd>
          <TechnicalValue value={weight.digest} />
        </dd>
      </dl>
    </>
  )
}
