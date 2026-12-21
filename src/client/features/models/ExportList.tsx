import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Dropdown } from "antd"
import { Box, ChevronDown, ChevronRight, Ellipsis, Package, PencilLine, Square, Trash2 } from "lucide-react"
import { useState } from "react"
import { evaluableAsset, onnxIssue } from "../../../contracts/compute/onnx"
import { predictionTarget } from "../../../contracts/http/datasets"
import { deployment, deploymentTargets, type ModelAsset, type ModelManifest } from "../../../contracts/http/models"
import { weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { dateTime, downloadPrefix, size } from "../../ui/format"
import { useRemoval, useRename } from "../../ui/ResourceActions"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
import { assetLabel } from "./library"
import { cancel, modelStates, modelsQuery } from "./queries"
import "./models.css"

interface Props {
  assets: ModelAsset[]
  federated: boolean
  dark: boolean
  selected: string
  onSelect: (id: string) => void
  onEvaluate: (id: string) => void
  onRemoved: (id: string) => void
}

function Files({ asset, dark }: { asset: ModelAsset; dark: boolean }) {
  const [preview, setPreview] = useState<ModelAsset["files"][number]>()
  const path = (name: string) => `models/${asset.id}/files/${name}`
  const prefix = downloadPrefix({ name: asset.displayName, createdAt: asset.createdAt })
  return (
    <section className="model-files">
      <h3>
        文件与推理包 <span className="context">· {assetLabel(asset)}</span>
      </h3>
      {[...asset.files].reverse().map((file) => {
        const target = deploymentTargets.find((key) => deployment[key].file === file.name)
        return (
          <div key={file.name} className="model-line model-file">
            {target ? <Package size={16} /> : <Box size={16} />}
            {target ? (
              <strong>{deployment[target].label} 推理包</strong>
            ) : (
              <button type="button" className="link" onClick={() => setPreview(file)} aria-label={`预览 ${file.name}`}>
                {file.name}
              </button>
            )}
            <span className="context">
              {target ? file.name : file.name === "model.onnx" ? "ONNX 模型" : "输入输出与版本"}
            </span>
            <span className="spacer" />
            <span>{size(file.bytes)}</span>
            <DownloadFile
              path={path(file.name)}
              name={`${prefix}-${file.name}`}
              label={target ? `下载 ${deployment[target].label} 包` : "下载"}
            />
          </div>
        )
      })}
      {preview && (
        <ArtifactPreview
          path={path(preview.name)}
          name={preview.name}
          title={preview.name}
          download={`${prefix}-${preview.name}`}
          bytes={preview.bytes}
          dark={dark}
          onClose={() => setPreview(undefined)}
        />
      )}
    </section>
  )
}

function Measurements({ info, bytes }: { info: ModelManifest; bytes?: number }) {
  const stats = info.benchmark
  if (!stats) return null
  const delta = bytes && info.floatBytes ? (100 * (info.floatBytes - bytes)) / info.floatBytes : undefined
  const ms = (value: number) => `${Number(value.toFixed(3))} ms`
  return (
    <>
      <dt>导出精度</dt>
      <dd>
        {info.precision?.toUpperCase() ?? "未声明"}
        {info.floatBytes &&
          info.floatBytes !== bytes &&
          bytes &&
          delta !== undefined &&
          ` · ${size(info.floatBytes)} → ${size(bytes)}（${delta < 0 ? "增加" : "减少"} ${Math.abs(delta).toFixed(1)}%）`}
      </dd>
      <dt>{deployment[info.checked_on ?? "cpu"].label} 基准</dt>
      <dd>
        中位数 {ms(stats.medianMs)} · P95 {ms(stats.p95Ms)} · 会话创建 {ms(stats.setupMs)}
        {stats.peakRssBytes != null && ` · 进程峰值约 ${size(stats.peakRssBytes)}`}
      </dd>
      <dt>测量条件</dt>
      <dd>
        {stats.cpu || stats.architecture} · {stats.threads} 线程 · 预热 {stats.warmup} 次 · 合成输入 {stats.repeat} 次
      </dd>
    </>
  )
}

function Details({ asset, dark, federated }: { asset: ModelAsset; dark: boolean; federated: boolean }) {
  const info = asset.manifest
  return (
    <div className="export-details">
      {asset.state !== "ready" && (
        <Alert
          type={asset.state === "failed" ? "error" : "info"}
          showIcon
          title={`${assetLabel(asset)} · ${asset.message}`}
        />
      )}
      {info && (
        <>
          {asset.state === "ready" && !evaluableAsset(asset) && (
            <Alert type="warning" showIcon title={onnxIssue(asset)} />
          )}
          <Files asset={asset} dark={dark} />
          <dl className="metadata">
            {info.epoch && (
              <>
                <dt>Checkpoint</dt>
                <dd>{weightLabel(info.epoch, federated)}</dd>
              </>
            )}
            <dt>任务</dt>
            <dd>
              {info.target_task_type.toUpperCase()}（{predictionTarget.unit}） ·{" "}
              {(info.targets ?? [info.edge_device_type ?? "cpu"]).map((key) => deployment[key].label).join(" / ")} ·
              ONNX Runtime {info.versions.onnxruntime}
            </dd>
            <dt>输入</dt>
            <dd>
              <code>
                {info.input} · float32 [{info.shape.join(", ")}]
              </code>
              {asset.origin === "export" && <span className="context"> · 前 {info.shape[1]} 圈单次预测</span>}
              {info.channels && <span className="context"> · {info.channels.join(" / ")}</span>}
              {info.jsonInput === false && (
                <div className="caution">原权重缺少输入标度，推理包仅接受已标准化的 .npy 特征。</div>
              )}
            </dd>
            <dt>输出</dt>
            <dd>
              <code>{info.output}</code>
              {info.maxAbsoluteError !== undefined &&
                ` · ${info.sampleCount ? `${info.sampleCount} 组` : ""}合成输入最大偏差 ${Number(info.maxAbsoluteError.toPrecision(3))} 圈`}
            </dd>
            <Measurements info={info} bytes={asset.files.find((f) => f.name === "model.onnx")?.bytes} />
            <dt>SHA-256</dt>
            <dd>
              <TechnicalValue value={info.modelSha256} />
            </dd>
          </dl>
        </>
      )}
    </div>
  )
}

function ExportRow({
  asset,
  selected,
  onSelect,
  onEvaluate,
  onRemoved,
}: Omit<Props, "assets" | "dark" | "federated"> & { asset: ModelAsset }) {
  const expanded = selected === asset.id
  const graph = asset.files.find((f) => f.name === "model.onnx")
  const remove = useRemoval()
  const rename = useRename()
  const path = `models/${asset.id}`
  const client = useQueryClient()
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["experiments", "references"] }),
      ...["models", "logs", "runs", "activity"].map((key) => client.invalidateQueries({ queryKey: [key] })),
    ])
  const { message } = App.useApp()
  const stop = useMutation({
    mutationFn: cancel,
    onSuccess: () => client.invalidateQueries({ queryKey: ["models"] }),
    onError: (error) => void message.error(error.message),
  })
  const discard = () =>
    void remove({
      path,
      label: "ONNX 模型",
      onRemoved: async () => {
        onRemoved(asset.id)
        client.setQueryData(modelsQuery.queryKey, (old) => old?.filter((item) => item.id !== asset.id))
        await refresh()
      },
    })
  return (
    <div className="export-row">
      <div className="export-summary">
        {!asset.sourceId && expanded ? (
          <strong>{assetLabel(asset)}</strong>
        ) : (
          <button
            type="button"
            className="export-toggle"
            title={asset.displayName}
            aria-expanded={expanded}
            onClick={() => onSelect(expanded ? "" : asset.id)}
          >
            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <span>ONNX · {assetLabel(asset)}</span>
          </button>
        )}
        <span className={asset.state === "ready" ? "positive" : asset.state === "failed" ? "negative" : "context"}>
          {modelStates[asset.state]}
        </span>
        <span className="context">{graph && size(graph.bytes)}</span>
        <time className="context">{dateTime(asset.createdAt)}</time>
        <div className="export-actions">
          {asset.finishedAt === null && (
            <Button danger icon={<Square size={13} />} loading={stop.isPending} onClick={() => stop.mutate(asset.id)}>
              取消
            </Button>
          )}
          {evaluableAsset(asset) && (
            <Button aria-label={`评估 ${asset.displayName}`} onClick={() => onEvaluate(asset.id)}>
              评估
            </Button>
          )}
          {graph && !expanded && (
            <DownloadFile
              path={`${path}/files/${graph.name}`}
              name={`${downloadPrefix({ name: asset.displayName, createdAt: asset.createdAt })}-${graph.name}`}
            />
          )}
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "rename",
                  label: "重命名",
                  icon: <PencilLine size={14} />,
                  onClick: () => rename(path, "模型", asset.name, refresh, asset.displayName),
                },
                {
                  key: "delete",
                  label: "删除 ONNX 模型",
                  danger: true,
                  disabled: asset.finishedAt === null,
                  icon: <Trash2 size={14} />,
                  onClick: discard,
                },
              ],
            }}
          >
            <Button type="text" aria-label={`更多操作 ${asset.displayName}`} icon={<Ellipsis size={16} />} />
          </Dropdown>
        </div>
      </div>
    </div>
  )
}

export function ExportList({ assets, federated, dark, ...props }: Props) {
  const current = assets.find((asset) => asset.id === props.selected)
  return (
    <section className="export-list" aria-label="ONNX 导出记录">
      {assets.map((asset) => (
        <ExportRow key={asset.id} {...props} asset={asset} />
      ))}
      {current && <Details key={current.id} asset={current} dark={dark} federated={federated} />}
    </section>
  )
}
