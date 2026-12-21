import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Empty, Segmented, Select, Spin } from "antd"
import { Box, ChevronRight, Package, PencilLine, RefreshCw, Square, Trash2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { evaluableAsset, onnxIssue } from "../../../contracts/compute/onnx"
import { predictionTarget } from "../../../contracts/http/datasets"
import { deployment, deploymentTargets, type ModelAsset, type ModelManifest } from "../../../contracts/http/models"
import { weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { count, dateTime, downloadPrefix, size } from "../../ui/format"
import { useRemoval, useRename } from "../../ui/ResourceActions"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { useResourceSidebar } from "../../workbench/navigation"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
import { Evaluation, type EvaluationActions } from "./Evaluation"
import { cancel, modelsQuery, modelStates as states, weightKey, weightsQuery } from "./queries"
import { Weights } from "./Weights"
import "./models.css"

interface Props extends EvaluationActions {
  dark: boolean
  id: string
  onSelect: (id: string) => void
  onRun: (id: string) => void
  onTraining: () => void
}

function Files({ asset, dark }: { asset: ModelAsset; dark: boolean }) {
  const [preview, setPreview] = useState<ModelAsset["files"][number]>()
  const path = (name: string) => `models/${asset.id}/files/${name}`
  const prefix = downloadPrefix({ name: asset.displayName, createdAt: asset.createdAt })
  return (
    <section className="model-section">
      <h2>文件</h2>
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

function Details({ asset, ...props }: Props & { asset: ModelAsset }) {
  const info = asset.manifest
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
  return (
    <article className="model-detail">
      <div className="model-line">
        <h2>{asset.displayName}</h2>
        <span className={asset.state === "ready" ? "positive" : asset.state === "failed" ? "negative" : "context"}>
          {states[asset.state]}
        </span>
        <span className="spacer" />
        <Button
          type="text"
          icon={<PencilLine size={14} />}
          onClick={() => rename(path, "模型", asset.name, refresh, asset.displayName)}
        >
          重命名
        </Button>
        {asset.finishedAt !== null && (
          <Button
            type="text"
            danger
            icon={<Trash2 size={14} />}
            onClick={() =>
              void remove({
                path,
                label: "模型",
                onRemoved: async () => {
                  await refresh()
                  props.onSelect("onnx")
                },
              })
            }
          >
            删除模型
          </Button>
        )}
        {asset.sourceId && (
          <Button type="link" onClick={() => asset.sourceId && props.onRun(asset.sourceId)}>
            来源实验 · {asset.sourceName} <ChevronRight size={13} />
          </Button>
        )}
      </div>
      <div className="model-line context">
        <span>{asset.origin === "upload" ? "自定义 ONNX" : "训练权重导出"}</span>
        {info?.epoch && <span>{weightLabel(info.epoch)}</span>}
        <time>{dateTime(asset.createdAt)}</time>
      </div>
      {info ? (
        <>
          {asset.state === "failed" && <Alert type="warning" showIcon title={asset.message} />}
          <dl className="metadata">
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
          {evaluableAsset(asset) ? (
            <Evaluation {...props} asset={asset} />
          ) : (
            asset.state === "ready" && <Alert type="warning" showIcon title={onnxIssue(asset)} />
          )}
          <Files asset={asset} dark={props.dark} />
        </>
      ) : (
        <Alert
          type={asset.state === "failed" ? "error" : "info"}
          showIcon
          title={asset.message}
          action={
            asset.finishedAt === null ? (
              <Button danger icon={<Square size={13} />} loading={stop.isPending} onClick={() => stop.mutate(asset.id)}>
                取消
              </Button>
            ) : undefined
          }
        />
      )}
    </article>
  )
}

export default function Models(props: Props) {
  const sidebar = useResourceSidebar()
  const { visible, id, onSelect } = props
  const { data = [], isLoading, error, isFetching, refetch } = useQuery({ ...modelsQuery, enabled: visible })
  const trained = useQuery({ ...weightsQuery, enabled: visible })
  const weights = trained.data ?? []
  const selected =
    id.startsWith(weightKey("")) && id !== weightKey("") ? weights.find((w) => weightKey(w.id) === id) : weights[0]
  const native = !id || id.startsWith(weightKey(""))
  const current = !id || id === "onnx" || native ? data[0] : data.find((a) => a.id === id)
  const collection = native ? "weights" : "onnx"
  const focused = native ? selected?.id : current?.id
  const last = useRef({ weights: "", onnx: "" })
  useEffect(() => {
    if (!visible || !focused) return
    last.current[collection] = focused
    // Bind the initial row before a background job can insert a newer result above it.
    const key = collection === "weights" ? weightKey(focused) : focused
    if (id !== key) onSelect(key)
  }, [collection, focused, id, onSelect, visible])

  function changeCollection(value: string) {
    if (value === "weights") {
      const match =
        weights.find((w) => w.id === last.current.weights) ?? weights.find((w) => w.id === current?.sourceId)
      onSelect(weightKey(match?.id ?? ""))
    } else {
      const match = data.find((m) => m.id === last.current.onnx) ?? data.find((m) => m.sourceId === selected?.id)
      onSelect(match?.id ?? "onnx")
    }
  }
  return (
    <div className="page models-page">
      <div className="page-heading">
        <h1>模型库</h1>
        <Segmented
          aria-label="模型类型"
          value={collection}
          onChange={changeCollection}
          options={[
            { value: "weights", label: `训练权重 (${count(weights.length)})` },
            { value: "onnx", label: `ONNX (${count(data.length)})` },
          ]}
        />
        {!sidebar && native && weights.length > 0 && (
          <Select
            className="model-picker"
            aria-label="选择训练运行"
            showSearch={{ optionFilterProp: "label" }}
            value={selected ? weightKey(selected.id) : undefined}
            options={weights.map((run) => ({
              value: weightKey(run.id),
              label: `${run.name} · ${dateTime(run.createdAt)}`,
            }))}
            onChange={onSelect}
          />
        )}
        {!sidebar && !native && data.length > 0 && (
          <Select
            className="model-picker"
            aria-label="选择模型"
            showSearch={{ optionFilterProp: "label" }}
            placeholder="选择导出记录"
            value={current?.id}
            onChange={onSelect}
            options={data.map((a) => ({
              value: a.id,
              label: `${a.displayName} · ${states[a.state]} · ${dateTime(a.createdAt)}`,
            }))}
          />
        )}

        <span className="spacer" />
        {!sidebar && (
          <Button
            aria-label="刷新模型"
            icon={<RefreshCw size={15} />}
            loading={native ? trained.isFetching : isFetching}
            onClick={() => void (native ? trained.refetch() : refetch())}
          />
        )}
      </div>
      {native ? (
        trained.error ? (
          <Alert
            type="error"
            title={trained.error.message}
            action={<Button onClick={() => void trained.refetch()}>重试</Button>}
          />
        ) : selected ? (
          <Weights key={selected.id} run={selected} {...props} />
        ) : trained.isLoading ? (
          <Spin />
        ) : (
          <Empty description={weights.length ? "找不到所选权重，请从模型库重新选择" : "还没有训练权重"}>
            <Button onClick={props.onTraining}>前往模型训练</Button>
          </Empty>
        )
      ) : (
        <>
          {error && (
            <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
          )}
          {current ? (
            <Details key={current.id} {...props} asset={current} />
          ) : isLoading ? (
            <div className="center">
              <Spin />
            </div>
          ) : (
            !error && (
              <Empty
                image={<Box size={54} strokeWidth={1} />}
                styles={{ image: { height: 62 } }}
                description={data.length ? "找不到所选模型，请从模型库重新选择" : "暂无 ONNX 导出记录"}
              >
                <Button onClick={() => changeCollection("weights")}>选择训练权重</Button>
              </Empty>
            )
          )}
        </>
      )}
    </div>
  )
}
