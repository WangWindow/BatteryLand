import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Empty, Segmented, Select, Spin } from "antd"
import { Box, ChevronRight, Package, PencilLine, RefreshCw, Square, Trash2 } from "lucide-react"
import { useState } from "react"
import type { ModelAsset, ModelManifest } from "../../../contracts/http/models"
import { weightLabel } from "../../../contracts/http/transfer"
import { DownloadFile } from "../../ui/DownloadFile"
import { count, dateTime, downloadPrefix, size } from "../../ui/format"
import { useRemoval, useRename } from "../../ui/ResourceActions"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { useResourceSidebar } from "../../workbench/navigation"
import { ArtifactPreview } from "../artifacts/ArtifactPreview"
import { Evaluation, type EvaluationActions, onnxInput } from "./Evaluation"
import { cancel, modelsQuery, modelStates as states, weightKey, weightsQuery } from "./queries"
import { Upload } from "./Upload"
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
      {[...asset.files].reverse().map((file) => (
        <div key={file.name} className="model-line model-file">
          {file.name === "cpu.zip" ? <Package size={16} /> : <Box size={16} />}
          {file.name === "cpu.zip" ? (
            <strong>{file.name}</strong>
          ) : (
            <button type="button" className="link" onClick={() => setPreview(file)} aria-label={`预览 ${file.name}`}>
              {file.name}
            </button>
          )}
          <span className="context">
            {file.name === "cpu.zip"
              ? "ONNX、Python 推理代码、依赖清单和示例"
              : file.name === "model.onnx"
                ? "单文件 CPU 模型"
                : "输入输出、来源和版本"}
          </span>
          <span className="spacer" />
          <span>{size(file.bytes)}</span>
          <DownloadFile
            path={path(file.name)}
            name={`${prefix}-${file.name}`}
            label={file.name === "cpu.zip" ? "下载推理包" : "下载"}
          />
        </div>
      ))}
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
  const converted = info.precision === "fp16" || info.precision === "int8"
  const delta = bytes && info.floatBytes ? (100 * (info.floatBytes - bytes)) / info.floatBytes : undefined
  const precision: Record<NonNullable<ModelManifest["precision"]>, string> = {
    fp32: "FP32 浮点权重",
    fp16: "FP16 半精度权重 · 层归一化等对精度敏感的运算和输入输出保持 float32",
    int8: `INT8 动态量化 · ${info.quantizedOperators} 个整数矩阵乘法，输入输出保持 float32`,
  }
  const ms = (value: number) => `${Number(value.toFixed(3))} ms`
  return (
    <>
      <dt>导出精度</dt>
      <dd>
        {info.precision ? precision[info.precision] : "导入的模型，未声明精度"}
        {converted &&
          info.floatBytes &&
          bytes &&
          delta !== undefined &&
          ` · ${size(info.floatBytes)} → ${size(bytes)}（${delta < 0 ? "增加" : "减少"} ${Math.abs(delta).toFixed(1)}%）`}
      </dd>
      <dt>CPU 推理</dt>
      <dd>
        中位数 {ms(stats.medianMs)} · P95 {ms(stats.p95Ms)} · 会话创建 {ms(stats.setupMs)}
        {stats.peakRssBytes != null && ` · 进程峰值约 ${size(stats.peakRssBytes)}`}
      </dd>
      <dt>测量条件</dt>
      <dd>
        {stats.cpu ?? stats.architecture} · {stats.threads} 线程 · 单电芯预热 {stats.warmup} 次后测量 {stats.repeat} 次
        <div className="context">
          合成输入，计时不含文件读取和预处理。峰值内存包含 Python 与运行库。
          {converted && "请用真实数据与原模型对照，转换可能改变误差和时延。"}
        </div>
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
          <dl className="metadata">
            <dt>任务</dt>
            <dd>EOL 预测（圈） · CPU · ONNX Runtime {info.versions.onnxruntime}</dd>
            <dt>输入</dt>
            <dd>
              <code>
                {info.input} · float32 [{info.shape.join(", ")}]
              </code>
              · {info.shape[1]} 圈 × 3 通道 × {info.shape[3]} 点
            </dd>
            <dt>输出</dt>
            <dd>
              <code>{info.output}</code> ·
              {info.maxAbsoluteError !== undefined
                ? `与原模型在 3 组合成输入上的最大偏差 ${Number(info.maxAbsoluteError.toPrecision(3))} 圈`
                : "已通过结构检查和 CPU 试运行"}
            </dd>
            <Measurements info={info} bytes={asset.files.find((f) => f.name === "model.onnx")?.bytes} />
            <dt>SHA-256</dt>
            <dd>
              <TechnicalValue value={info.modelSha256} />
            </dd>
          </dl>
          <Evaluation {...props} {...onnxInput(asset, info)} />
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
  const native = id.startsWith(weightKey("")) || (!id && !data.length && weights.length > 0)
  const current = !id || id === "onnx" || native ? data[0] : data.find((a) => a.id === id)
  return (
    <div className="page models-page">
      <div className="page-heading">
        <h1>模型库</h1>
        <Segmented
          aria-label="模型类型"
          value={native ? "weights" : "onnx"}
          onChange={(value) => onSelect(value === "weights" ? weightKey(selected?.id ?? "") : (current?.id ?? "onnx"))}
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
            placeholder="选择已登记的模型"
            value={current?.id}
            onChange={onSelect}
            options={data.map((a) => ({ value: a.id, label: `${a.displayName} · ${states[a.state]}` }))}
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
        {native ? (
          <span className="context">训练完成后，可在这里评估权重或导出 ONNX</span>
        ) : (
          <Upload onSelect={onSelect} />
        )}
      </div>
      {native ? (
        <>
          {trained.error ? (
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
              <p className="fine-print">基线、联邦与迁移训练完成后，权重会自动归档到这里。</p>
              <Button onClick={props.onTraining}>前往模型训练</Button>
            </Empty>
          )}
          <details className="model-protocol">
            <summary>训练权重如何复用</summary>
            <p>
              评估、迁移和域诊断直接读取实验目录的 <code>checkpoint/</code>。也可以导出 ONNX 在 CPU 上推理。旧版 npz
              权重需重新训练。
            </p>
          </details>
        </>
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
                description={data.length ? "找不到所选模型，请从模型库重新选择" : "还没有模型"}
              >
                <p className="fine-print">从训练实验导出 CPU 推理包，或导入已有的 ONNX 文件。</p>
                <Button onClick={props.onTraining}>前往模型训练</Button>
              </Empty>
            )
          )}
          <details className="model-protocol" open={!current}>
            <summary>自定义 ONNX 接口规范</summary>
            <p>单个 .onnx 文件，上传上限 1 GiB。须内嵌权重，仅支持标准算子，不支持子图、控制流或稀疏权重。</p>
            <p>
              固定输入 <code>float32 [1, N, 3, P]</code>。前 N 条循环记录（1 至
              200），按归一化电压、倍率、相对容量排列，每圈 P 个点（16 至 512 的偶数）。充放电各占一半，预处理采用{" "}
              <code>batteryland.viq.v1</code>。
            </p>
            <p>
              输出 <code>float32 [1]</code> 或 <code>[1, 1]</code>，模型内反标准化后返回 EOL（圈）。
            </p>
          </details>
        </>
      )}
    </div>
  )
}
