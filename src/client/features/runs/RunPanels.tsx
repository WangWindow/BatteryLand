import { Empty, Segmented, Select, Table, type TableProps } from "antd"
import { useMemo, useState } from "react"
import { methodName } from "../../../contracts/compute/transfer"
import { deviceName, gpuName } from "../../../contracts/http/devices"
import type { EpochRecord, RunDetail, RunReport } from "../../../contracts/http/runs"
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

const groups = [
  ["train", "训练"],
  ["validation", "验证"],
  ["test", "测试"],
] as const
type Group = (typeof groups)[number][0]

/** 每轮指标来自 metrics.jsonl：指标由实验配置里的 metric 组件决定，选一个指标比较各分组。 */
export function Training({ run, dark }: { run: RunDetail; dark: boolean }) {
  const [cursor, setCursor] = useState<number>()
  const [picked, setPicked] = useState("mae")
  const colors = palette(dark)
  const shades: Record<Group, string> = { train: colors.accent, validation: colors.success, test: colors.warning }
  // 取各分组实际输出过的键
  const available = useMemo(() => {
    const keys = new Set<string>()
    for (const record of run.history)
      for (const [group] of groups) for (const key of Object.keys(record[group])) keys.add(key)
    return [...keys]
  }, [run.history])
  const metric = available.includes(picked) ? picked : available[0]
  const value = (record: EpochRecord, group: Group) => {
    const number = record[group][metric ?? ""]
    return typeof number === "number" ? number : null
  }
  const reported = groups.filter(([group]) => run.history.some((record) => value(record, group) !== null))
  const unit = metric === "mae" || metric === "rmse" ? "圈" : ""
  if (!run.history.length || !metric) return <Events run={run} key={run.id} />
  const epoch = run.history.find((item) => item.epoch === cursor) ?? run.history.at(-1)
  const lines: Line[] = reported.map(([group, label]) => ({
    id: group,
    label: `${label}集 ${metric}`,
    unit,
    color: shades[group],
    points: run.history.flatMap((record) => {
      const point = value(record, group)
      return point === null ? [] : [[record.epoch, point]]
    }),
  }))
  const columns: TableProps<EpochRecord>["columns"] = [
    { title: "轮次", dataIndex: "epoch", render: (n: number) => (n === run.bestEpoch ? `${n} · 最佳` : n) },
    ...(run.history.some((item) => item.stage !== undefined) ? [{ title: "阶段", dataIndex: "stage" }] : []),
    { title: "损失", align: "right", render: (_, record) => decimal(record.train.loss ?? null) },
    ...reported.map(([group, label]) => ({
      title: `${label} ${metric}${unit ? `（${unit}）` : ""}`,
      align: "right" as const,
      render: (_: unknown, record: EpochRecord) => decimal(value(record, group)),
    })),
  ]
  return (
    <>
      <div className="run-row report-heading">
        <h2>
          {metric}
          {unit && ` · ${unit}`}
        </h2>
        {reported.map(([group, label]) => (
          <span key={group} style={{ color: shades[group] }}>
            ● {label} {decimal(epoch ? value(epoch, group) : null)}
          </span>
        ))}
        <span className="context">第 {epoch?.epoch} 轮</span>
        <span className="spacer" />
        <Select
          size="small"
          aria-label="曲线指标"
          value={metric}
          options={available.map((key) => ({ value: key, label: key }))}
          onChange={setPicked}
          style={{ width: 132 }}
        />
        <span>
          {run.bestEpoch
            ? `选中第 ${run.bestEpoch} 轮 · 验证 MAE ${decimal(run.validation)}`
            : "无验证组 · 使用末轮权重"}
        </span>
      </div>
      <AsyncView label="训练曲线">
        <Plot
          dark={dark}
          active
          lines={lines}
          axis="轮次"
          min={1}
          max={run.epoch}
          cursor={epoch?.epoch}
          onPick={(n) => setCursor(Math.round(n))}
        />
      </AsyncView>
      <Table<EpochRecord>
        rowKey="epoch"
        size="small"
        columns={columns}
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
