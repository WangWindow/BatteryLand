import { Empty, Segmented, Table, type TableProps } from "antd"
import { useMemo, useState } from "react"
import type { Epoch } from "../../../contracts/compute/training"
import { methodName } from "../../../contracts/compute/transfer"
import { deviceName, gpuName } from "../../../contracts/http/devices"
import type { RunDetail, RunReport } from "../../../contracts/http/runs"
import type { Line } from "../../charts/curves/LinePlot"
import { AsyncView } from "../../ui/AsyncView"
import { DownloadFile } from "../../ui/DownloadFile"
import { feature } from "../../ui/feature"
import { count, decimal, size } from "../../ui/format"
import { palette } from "../../ui/theme"
import { Events } from "./Events"
import { RunArchive } from "./RunArchive"

const Plot = feature(async () => ({ default: (await import("../../charts/curves/LinePlot")).LinePlot }))
const ConfigEditor = feature(() => import("../../editor/ConfigEditor"))

export function Training({ run, dark }: { run: RunDetail; dark: boolean }) {
  const [cursor, setCursor] = useState<number>()
  const colors = palette(dark)
  const lines: Line[] = useMemo(
    () => [
      {
        id: "train",
        label: "训练集 MAE",
        unit: "圈",
        color: colors.accent,
        points: run.history.map((e) => [e.epoch, e.training]),
      },
      {
        id: "validation",
        label: "验证集 MAE",
        unit: "圈",
        color: colors.success,
        points: run.history.map((e) => [e.epoch, e.validation]),
      },
    ],
    [run.history, colors],
  )
  const columns: TableProps<Epoch>["columns"] = [
    { title: "轮次", dataIndex: "epoch", render: (n) => (n === run.bestEpoch ? `${n} · 最佳` : n) },
    {
      title: run.clients.length ? "本地加权 MSE" : "标准化 MSE",
      dataIndex: "loss",
      align: "right",
      render: (n) => Number(n.toPrecision(6)),
    },
    { title: "训练 MAE（圈）", dataIndex: "training", align: "right", render: decimal },
    { title: "验证 MAE（圈）", dataIndex: "validation", align: "right", render: decimal },
  ]
  if (!run.history.length) return <Events run={run} key={run.id} />
  const epoch = run.history.find((item) => item.epoch === cursor) ?? run.history.at(-1)
  return (
    <>
      <div className="run-row report-heading">
        <h2>{run.clients.length ? "全局模型 · " : ""}平均绝对误差 · 圈</h2>
        <span style={{ color: colors.accent }}>● 训练 {decimal(epoch?.training)}</span>
        {run.counts.validation > 0 && (
          <span style={{ color: colors.success }}>● 验证 {decimal(epoch?.validation)}</span>
        )}
        <span className="context">第 {epoch?.epoch} 轮</span>
        <span className="spacer" />
        <span>
          {run.bestEpoch
            ? `选中轮次的验证 MAE ${decimal(run.validation)} · 第 ${run.bestEpoch} 轮`
            : "无验证组 · 使用末轮权重"}
        </span>
      </div>
      <AsyncView label="训练曲线">
        <Plot
          dark={dark}
          active
          lines={run.counts.validation ? lines : lines.slice(0, 1)}
          axis="轮次"
          min={1}
          max={run.epoch}
          cursor={epoch?.epoch}
          onPick={(n) => setCursor(Math.round(n))}
        />
      </AsyncView>
      <Table<Epoch>
        rowKey="epoch"
        size="small"
        columns={run.counts.validation ? columns : columns.slice(0, -1)}
        dataSource={[...run.history].reverse()}
        onRow={(row) => ({ onClick: () => setCursor(row.epoch) })}
        rowClassName={(row) => (row.epoch === epoch?.epoch ? "picked-estimate" : "")}
        scroll={{ x: 540 }}
        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
      />
    </>
  )
}

export function Configuration({ run, peers, dark }: { run: RunDetail; peers: RunReport[]; dark: boolean }) {
  const [choice, setChoice] = useState("")
  const other = peers.find((r) => r.id === choice) ?? peers[0]
  return (
    <>
      {peers.length > 1 && (
        <div className="run-row">
          <span>对照配置</span>
          <Segmented
            aria-label="对照配置"
            value={other?.id}
            options={peers.map((r) => ({ label: `R${r.number}`, value: r.id }))}
            onChange={setChoice}
          />
        </div>
      )}
      <p className="fine-print">
        {other
          ? `对照 R${other.number} 与当前 R${run.number} 的提交配置。红色为对照内容，绿色为当前内容。`
          : "当前显示提交时的只读配置。可基于此版本新建实验。"}
      </p>
      {run.trial && (
        <p className="fine-print">
          本组共用同一份迁移计划。当前执行{methodName[run.trial.method]}，训练电芯 {run.trial.trainCount} 块。
          {run.trial.seed != null && `种子 ${run.trial.seed}。`}
          {other?.trial && `对照执行${methodName[other.trial.method]}，训练电芯 ${other.trial.trainCount} 块。`}
          {other?.trial?.seed != null && `对照种子 ${other.trial.seed}。`}具体成员和权重见 context.json。
        </p>
      )}
      <AsyncView label="运行配置">
        <ConfigEditor dark={dark} text={run.yaml} original={other?.yaml} />
      </AsyncView>
    </>
  )
}

export function Artifacts({ run }: { run: RunDetail }) {
  const { versions, application, model, features, threads, gpu } = run.environment
  return (
    <>
      {run.state === "succeeded" && <RunArchive run={run} />}
      <dl className="metadata">
        <dt>运行环境</dt>
        <dd>
          BatteryLand {application}
          {run.environment.buildId && ` (${run.environment.buildId})`} ·{" "}
          {gpu ? gpuName(gpu) : gpu === null ? "CPU" : deviceName(run.config.device)} · CPU {threads} 线程
          {run.environment.pythonEnvironment && ` · 环境 ${run.environment.pythonEnvironment}`}
          {gpu && versions?.cuda && ` · CUDA ${versions.cuda}`}
          {versions &&
            ` · Python ${versions.python} · ${run.config.model === "ONNX" ? `ONNX Runtime ${versions.onnxruntime}` : `PyTorch ${versions.torch}`} · NumPy ${versions.numpy}`}
          {!!run.clients.length && versions?.flower && ` · Flower ${versions.flower}`}
        </dd>
        <dt>模型</dt>
        <dd>
          {run.config.model} · <code>{model}</code>
          {run.parameters !== null && ` · ${count(run.parameters)} 个参数`}
        </dd>
        <dt>预处理</dt>
        <dd>
          {features} · {run.config.early_cycles} × 3 × {run.config.points_per_cycle}
        </dd>
        {run.config.model !== "ONNX" && (
          <>
            <dt>标签变换</dt>
            <dd>
              {run.trial && run.trial.method !== "scratch" ? "源域" : "训练"}均值 {decimal(run.mean)} · 尺度{" "}
              {decimal(run.scale)}
            </dd>
          </>
        )}
        {run.estimates.length > 0 && (
          <>
            <dt>评估标识</dt>
            <dd>
              <code>{run.testKey}</code>
            </dd>
          </>
        )}
      </dl>
      {run.artifacts.length ? (
        <ul className="run-artifacts">
          {run.artifacts.map((file) => (
            <li key={file.name}>
              <div className="run-row">
                <strong>{file.name}</strong>
                {file.name === "best.npz" && (
                  <span>
                    验证最佳 · 第 {run.bestEpoch} 轮{run.counts.test > 0 && " · 用于测试"}
                  </span>
                )}
                {file.name === "last.npz" && <span>训练结束 · 第 {run.epoch} 轮</span>}
                {file.name === "checkpoint/model.safetensors" && (
                  <span>{run.bestEpoch ? `验证最佳 · 第 ${run.bestEpoch} 轮` : `训练结束 · 第 ${run.epoch} 轮`}</span>
                )}
                <span className="spacer" />
                <span>{size(file.bytes)}</span>
                <DownloadFile
                  path={`runs/${run.id}/artifacts/${encodeURIComponent(file.name)}`}
                  name={`R${run.number}-${file.name}`}
                />
              </div>
              <code>SHA-256　{file.digest}</code>
            </li>
          ))}
        </ul>
      ) : (
        <Empty description="本次运行还没有已归档的产物" />
      )}
    </>
  )
}
